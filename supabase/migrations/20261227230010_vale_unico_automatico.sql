-- Una preventa facturada con varias reservas en efectivo pide UN vale por todas.
-- Va DESPUÉS de desplegar `operar-caja` y `aplicar-anticipo-facturado`: con las
-- anteriores, el pedido de varias se rechaza (no sale ningún vale).
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.preventas_cerrar_facturadas()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  p record; a record; k record;
  v_cerradas int := 0; v_dest uuid[]; v_pend text[]; v_ok text[]; v_auto text[]; v_cod text; v_dif jsonb;
  v_ef numeric; v_min int;
  v_vale_ids bigint[]; v_vale_monto numeric; v_vale_cods text[]; v_uno bigint;
BEGIN
  -- Un envío que nunca contestó no traba la reserva para siempre.
  UPDATE public.preventas
     SET estado = CASE WHEN externo_id IS NOT NULL THEN 'viva' ELSE 'fallida' END,
         error = coalesce(error, 'el envío no terminó'), updated_at = now()
   WHERE estado = 'enviando' AND updated_at < now() - interval '10 minutes';

  -- El vale del anticipo que todavía no salió: se reintenta cada ~9 minutos
  -- durante media hora; después, se avisa una vez. Lo facturado al crédito no
  -- lleva vale: se abona al final de esta función.
  -- Las reservas de una misma factura van en UN vale (2026-12-26). Un vale que
  -- alguien anuló no se vuelve a pedir solo: lo termina la persona.
  FOR a IN
    SELECT z.pv_id, z.branch_id, z.facturada_at, array_agg(z.id ORDER BY z.id) AS ids, sum(z.ef) AS ef,
           string_agg(DISTINCT z.cod, ' ') AS cods
      FROM (SELECT r.id, r.branch_id, pv.id AS pv_id, pv.facturada_at, public.reserva_anticipo_solo_efectivo(r.id) AS ef,
                   coalesce(r.pedido, 'R-' || lpad(r.id::text, 6, '0')) AS cod
              FROM public.app_reservas r
              JOIN public.preventas pv ON pv.id = r.preventa_id
              LEFT JOIN public.sales_invoices si ON si.id = pv.sales_invoice_id
             WHERE pv.estado = 'facturada' AND r.estado = 'lista'
               AND pv.facturada_at > now() - interval '2 hours'
               AND si.tipo_pago IS DISTINCT FROM 'credito'
               AND NOT EXISTS (SELECT 1 FROM public.apartado_aplicaciones x WHERE x.reserva_id = r.id)
               AND NOT EXISTS (SELECT 1 FROM public.caja_movimientos_portal m
                                WHERE m.tipo_codigo = 'APLICA_ANTICIPO' AND m.anulado_por IS NOT NULL AND m.registrado_at >= pv.facturada_at
                                  AND (m.reserva_id = r.id OR m.apartado_previo->'partes' @> jsonb_build_array(jsonb_build_object('reserva_id', r.id))))) z
     WHERE z.ef IS NOT NULL
     GROUP BY 1, 2, 3
  LOOP
    v_min := floor(extract(epoch FROM now() - a.facturada_at) / 60)::int;
    IF v_min < 30 THEN
      IF v_min >= 3 AND (v_min / 3) % 3 = 0 THEN
        PERFORM public.preventa_pedir_vale_de_anticipos(a.ids, a.pv_id, a.branch_id, a.ef, a.cods);
      END IF;
      CONTINUE;
    END IF;
    FOREACH v_uno IN ARRAY a.ids LOOP
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.notifications n
                             WHERE n.type = 'RESERVA_APP' AND n.created_at >= a.facturada_at
                               AND n.metadata->>'check_key' = 'reserva_anticipo_manual:' || v_uno);
      v_dest := public.destinatarios_de_reservas(a.branch_id);
      IF v_dest IS NOT NULL THEN
        PERFORM public.notify_employees(v_dest, 'RESERVA_APP',
          'Reserva facturada · ' || (SELECT coalesce(r.pedido, 'R-' || lpad(r.id::text, 6, '0')) FROM public.app_reservas r WHERE r.id = v_uno),
          'El anticipo no se pudo aplicar solo. Termínala con «Retirar».', '/reservas',
          jsonb_build_object('check_key', 'reserva_anticipo_manual:' || v_uno, 'preventa_id', a.pv_id), true, a.branch_id::int);
      END IF;
    END LOOP;
  END LOOP;

  FOR p IN
    SELECT pv.id, pv.branch_id, pv.reservas_ids, pv.externo_ref, pv.enviada_por, pv.origen,
           si.id AS si_id, si.correlativo, si.codigo_generacion, si.tipo_pago
      FROM public.preventas pv
      JOIN public.sales_invoices si ON si.erp_invoice_id = pv.externo_id
     WHERE (pv.estado = 'viva' OR (pv.estado = 'descartada' AND pv.error = 'La borraron en caja.')) AND pv.sistema = 'caja' AND pv.externo_id IS NOT NULL
       AND si.branch_id = pv.branch_id AND public.venta_valida(si.estado)
       FOR UPDATE OF pv SKIP LOCKED
  LOOP
    UPDATE public.preventas
       SET estado = 'facturada', sales_invoice_id = p.si_id, codigo_generacion = p.codigo_generacion,
           facturada_at = now(), updated_at = now()
     WHERE id = p.id;

    -- ¿Se cobró lo prometido? (2026-11-16). Un error acá no frena el cierre.
    BEGIN
      v_dif := public.preventa_cobro_distinto(p.id);
      IF v_dif IS NOT NULL THEN
        UPDATE public.preventas SET cobro_distinto = v_dif WHERE id = p.id;
        IF coalesce((v_dif->>'alerta')::boolean, false) THEN
          v_dest := (SELECT array_agg(DISTINCT x) FROM unnest(coalesce(public.destinatarios_de_reservas(p.branch_id), '{}') || p.enviada_por) x
                      WHERE x IS NOT NULL);
          IF v_dest IS NOT NULL THEN
            PERFORM public.notify_employees(v_dest, 'PREVENTA_COBRO_DISTINTO',
              'Se cobró distinto · preventa #' || coalesce(p.externo_ref, p.id::text),
              'Se prometió $' || to_char((v_dif->>'total_prometido')::numeric, 'FM999990.00')
                || ' y se facturó $' || to_char((v_dif->>'total_cobrado')::numeric, 'FM999990.00')
                || ' (factura ' || coalesce(p.correlativo, '') || ').',
              CASE WHEN p.origen = 'directa' THEN '/preventa' ELSE '/reservas' END,
              jsonb_build_object('check_key', 'preventa_cobro_distinto:' || p.id, 'preventa_id', p.id, 'diferencia', v_dif),
              true, p.branch_id::int);
          END IF;
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'preventa % comparar cobro: %', p.id, SQLERRM;
    END;

    IF cardinality(p.reservas_ids) = 0 THEN CONTINUE; END IF;
    v_pend := ARRAY[]::text[]; v_ok := ARRAY[]::text[]; v_auto := ARRAY[]::text[];
    v_vale_ids := '{}'; v_vale_monto := 0; v_vale_cods := '{}';

    FOR a IN SELECT * FROM public.app_reservas WHERE id = ANY (p.reservas_ids) AND preventa_id = p.id ORDER BY id FOR UPDATE LOOP
      v_cod := coalesce(a.pedido, 'R-' || lpad(a.id::text, 6, '0'));
      SELECT * INTO k FROM public.reserva_cuenta(a.id);
      -- Al crédito y con algo pagado: se abona al final, en un solo movimiento
      -- con las demás de esta factura, esté lista o ya amarrada a la venta.
      IF p.tipo_pago = 'credito' AND EXISTS (SELECT 1 FROM public.anticipos_sin_abonar(p.si_id) z WHERE z.reserva_id = a.id) THEN
        v_auto := v_auto || v_cod;
        CONTINUE;
      END IF;
      IF a.estado NOT IN ('pendiente', 'lista') THEN
        v_pend := v_pend || (v_cod || ' ya estaba ' || a.estado);
        CONTINUE;
      END IF;
      IF k.pagado > 0.004 AND NOT EXISTS (SELECT 1 FROM public.apartado_aplicaciones x WHERE x.reserva_id = a.id) THEN
        -- Todo en efectivo y lista: el vale lo pide la base, como «Retirar».
        v_ef := CASE WHEN a.estado = 'lista' THEN public.reserva_anticipo_solo_efectivo(a.id) END;
        IF v_ef IS NOT NULL THEN
          -- Se junta con las demás de esta factura: un solo vale, abajo.
          v_vale_ids := v_vale_ids || a.id;
          v_vale_monto := v_vale_monto + v_ef;
          IF NOT v_cod = ANY (v_vale_cods) THEN v_vale_cods := v_vale_cods || v_cod; END IF;
          CONTINUE;
        END IF;
        v_pend := v_pend || (v_cod || ': tiene $' || to_char(k.pagado, 'FM999990.00') || ' pagado; termínala con «Retirar»');
        CONTINUE;
      END IF;
      BEGIN
        UPDATE public.app_reservas
           SET estado = 'retirada', cerrada_at = now(), updated_at = now(),
               pago_estado = CASE WHEN pago_estado IN ('pendiente', 'anticipo') THEN 'pagado' ELSE pago_estado END,
               pagado_at = coalesce(pagado_at, now())
         WHERE id = a.id;
        INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
        VALUES (NULL, 'RESERVA_RETIRADA', a.id::text,
                jsonb_build_object('por', 'factura', 'preventa', p.id, 'factura', p.correlativo, 'sales_invoice_id', p.si_id),
                a.branch_id, 'SYSTEM');
        IF a.origen = 'app' THEN
          INSERT INTO public.app_cliente_avisos (customer_id, tipo, ref, titulo, cuerpo, url)
          VALUES (a.customer_id, 'reserva', 'base:retirada:' || v_cod, '¡Gracias por tu compra!',
                  a.producto_nombre || ' ya es tuyo. Tu reserva quedó entregada.', '/reservas')
          ON CONFLICT (customer_id, tipo, ref) DO NOTHING;
        END IF;
        v_ok := v_ok || v_cod;
        v_cerradas := v_cerradas + 1;
      EXCEPTION WHEN OTHERS THEN
        v_pend := v_pend || (v_cod || ': no se pudo cerrar (' || SQLERRM || ')');
      END;
    END LOOP;

    IF cardinality(v_vale_ids) > 0 THEN
      BEGIN
        PERFORM public.preventa_pedir_vale_de_anticipos(v_vale_ids, p.id, p.branch_id, v_vale_monto, array_to_string(v_vale_cods, ' '));
        v_auto := v_auto || v_vale_cods;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'preventa % vale de los anticipos %: %', p.id, v_vale_ids, SQLERRM;
        SELECT v_pend || array_agg(z.cod || ': tiene $' || to_char(z.pagado, 'FM999990.00') || ' pagado; termínala con «Retirar»')
          INTO v_pend
          FROM (SELECT coalesce(r.pedido, 'R-' || lpad(r.id::text, 6, '0')) AS cod, c.pagado
                  FROM public.app_reservas r CROSS JOIN LATERAL public.reserva_cuenta(r.id) c
                 WHERE r.id = ANY (v_vale_ids) ORDER BY r.id) z;
      END;
    END IF;

    -- Las que esperan su vale no avisan ahora: el vale las cierra, y si no
    -- sale en media hora avisa el bloque de reintento.
    IF cardinality(v_ok) + cardinality(v_pend) = 0 THEN CONTINUE; END IF;
    v_dest := public.destinatarios_de_reservas(p.branch_id);
    IF v_dest IS NOT NULL THEN
      PERFORM public.notify_employees(v_dest, 'RESERVA_APP',
        CASE WHEN cardinality(v_pend) = 0 THEN 'Reserva entregada · ' ELSE 'Reserva facturada · ' END
          || coalesce(v_ok[1], split_part(coalesce(v_pend[1], ''), ':', 1)),
        CASE WHEN cardinality(v_ok) > 0 THEN 'Se cerró sola con la factura ' || coalesce(p.correlativo, '') || '.'
             ELSE 'Se facturó la preventa #' || coalesce(p.externo_ref, '') || '.' END
          || CASE WHEN cardinality(v_pend) > 0 THEN ' ' || array_to_string(v_pend, '. ') || '.' ELSE '' END,
        '/reservas', jsonb_build_object('check_key', 'reserva_facturada:' || p.id, 'preventa_id', p.id), true, p.branch_id::int);
    END IF;
  END LOOP;

  -- Un abono por FACTURA, por todo lo pagado de sus reservas (2026-12-26).
  -- Primera vez en esta misma pasada; después cada ~9 minutos hasta la media hora.
  FOR a IN
    SELECT z.sales_invoice_id, z.branch_id, max(z.desde) AS desde
      FROM public.anticipos_sin_abonar(NULL) z
     WHERE z.desde > now() - interval '30 minutes'
     GROUP BY 1, 2
  LOOP
    v_min := floor(extract(epoch FROM now() - a.desde) / 60)::int;
    CONTINUE WHEN (v_min / 3) % 3 <> 0;
    BEGIN
      PERFORM public.anticipos_pedir_abono(a.sales_invoice_id, a.branch_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'factura % abono de los anticipos: %', a.sales_invoice_id, SQLERRM;
    END;
  END LOOP;

  -- Pagado, facturado al crédito y sin abono después de media hora: el cliente
  -- aparece debiendo algo que ya pagó. Se avisa una vez por reserva.
  FOR a IN SELECT * FROM public.reservas_pagadas_sin_abono(2) LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.notifications n
                           WHERE n.type = 'RESERVA_APP' AND n.created_at >= a.desde
                             AND n.metadata->>'check_key' = 'reserva_sin_abono:' || a.reserva_id);
    v_dest := (SELECT array_agg(DISTINCT x)
                 FROM unnest(coalesce(public.destinatarios_de_reservas(a.branch_id), '{}')
                             || coalesce(public.destinatarios_de_modulo(a.branch_id::int, 'cuentas_por_cobrar'), '{}')) x
                WHERE x IS NOT NULL);
    CONTINUE WHEN v_dest IS NULL;
    PERFORM public.notify_employees(v_dest, 'RESERVA_APP', 'Pago sin abonar · ' || a.codigo,
      'El cliente ya pagó, pero su factura al crédito sigue sin ese abono. No le cobres: avisa a Soporte.',
      '/reservas', jsonb_build_object('check_key', 'reserva_sin_abono:' || a.reserva_id,
                                      'reserva_id', a.reserva_id, 'sales_invoice_id', a.sales_invoice_id), true, a.branch_id::int);
  END LOOP;
  RETURN v_cerradas;
END;
$function$;
