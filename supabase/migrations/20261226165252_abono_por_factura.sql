-- Un abono por factura, por todo lo pagado de sus reservas (2026-12-26).
--
-- Una reserva pagada con tarjeta o en línea se factura AL CRÉDITO y lo pagado
-- se abona a ese crédito. Dos cosas estaban mal:
--   · Si alguien amarraba la reserva a su venta antes de la pasada, el abono
--     no se hacía nunca y el cliente quedaba debiendo lo que ya había pagado.
--   · Salía un abono por reserva. Es una sola venta: va un solo abono.
SET lock_timeout = '5s';

-- Qué abono cubrió cada reserva, y qué productos cubre cada abono.
ALTER TABLE public.apartado_aplicaciones ADD COLUMN IF NOT EXISTS abono_id bigint REFERENCES public.creditos_abonos_portal(id);
CREATE INDEX IF NOT EXISTS apartado_aplicaciones_abono ON public.apartado_aplicaciones (abono_id) WHERE abono_id IS NOT NULL;
ALTER TABLE public.creditos_abonos_portal ADD COLUMN IF NOT EXISTS detalle text;

-- Reservas ya cerradas cuyo pago falta abonar a su factura al crédito.
CREATE TABLE IF NOT EXISTS public.reserva_abonos_pendientes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reserva_id bigint NOT NULL UNIQUE REFERENCES public.app_reservas(id),
  sales_invoice_id bigint NOT NULL,   -- sin FK: crearla bloquea sales_invoices
  monto numeric(12,2) NOT NULL CHECK (monto > 0),
  creado_por uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reserva_abonos_pendientes_factura ON public.reserva_abonos_pendientes (sales_invoice_id);
ALTER TABLE public.reserva_abonos_pendientes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reserva_abonos_pendientes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.reserva_abonos_pendientes TO authenticated;
GRANT ALL ON public.reserva_abonos_pendientes TO service_role;
DROP POLICY IF EXISTS reserva_abonos_pendientes_select ON public.reserva_abonos_pendientes;
CREATE POLICY reserva_abonos_pendientes_select ON public.reserva_abonos_pendientes FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('cuentas_por_cobrar', 'can_view')));
DROP POLICY IF EXISTS bloqueo_global ON public.reserva_abonos_pendientes;
CREATE POLICY bloqueo_global ON public.reserva_abonos_pendientes AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));

-- Los abonos de antes: uno por reserva, con su código como documento.
UPDATE public.apartado_aplicaciones a
   SET abono_id = b.id
  FROM public.creditos_abonos_portal b
 WHERE a.modo = 'CREDITO' AND a.abono_id IS NULL AND a.reserva_id IS NOT NULL
   AND b.branch_id = a.branch_id AND b.credito_erp = a.credito_erp AND b.forma = 'Recibo'
   AND b.monto = a.monto AND b.documento = 'R-' || lpad(a.reserva_id::text, 6, '0');
UPDATE public.creditos_abonos_portal b
   SET detalle = r.cantidad || ' ' || r.producto_nombre
  FROM public.apartado_aplicaciones a JOIN public.app_reservas r ON r.id = a.reserva_id
 WHERE a.abono_id = b.id AND b.detalle IS NULL;

-- LA lista de lo que falta abonar, y la única: la leen la pasada y el reclamo.
CREATE OR REPLACE FUNCTION public.anticipos_sin_abonar(p_invoice bigint DEFAULT NULL)
 RETURNS TABLE(reserva_id bigint, sales_invoice_id bigint, branch_id bigint, monto numeric, desde timestamptz, firma uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
  -- Las de una preventa ya facturada al crédito que siguen abiertas.
  SELECT r.id, si.id, si.branch_id::bigint, k.pagado, pv.facturada_at, pv.enviada_por
    FROM public.preventas pv
    JOIN public.sales_invoices si ON si.id = pv.sales_invoice_id
    JOIN public.app_reservas r ON r.preventa_id = pv.id AND r.id = ANY (pv.reservas_ids)
    CROSS JOIN LATERAL public.reserva_cuenta(r.id) k
   WHERE pv.estado = 'facturada' AND pv.facturada_at > now() - interval '3 days'
     AND (p_invoice IS NULL OR pv.sales_invoice_id = p_invoice)
     AND si.tipo_pago = 'credito' AND public.venta_valida(si.estado)
     AND r.estado IN ('pendiente', 'lista') AND NOT coalesce(r.pago_prueba, false) AND k.pagado > 0.004
     AND NOT EXISTS (SELECT 1 FROM public.apartado_aplicaciones x WHERE x.reserva_id = r.id)
  UNION ALL
  -- Las que se cerraron amarrándolas a su venta.
  SELECT r.id, si.id, si.branch_id::bigint, p.monto, p.created_at, coalesce(p.creado_por, r.cerrada_por)
    FROM public.reserva_abonos_pendientes p
    JOIN public.app_reservas r ON r.id = p.reserva_id AND r.estado = 'retirada'
    JOIN public.sales_invoices si ON si.id = p.sales_invoice_id
   WHERE (p_invoice IS NULL OR p.sales_invoice_id = p_invoice)
     AND si.tipo_pago = 'credito' AND public.venta_valida(si.estado)
     AND NOT EXISTS (SELECT 1 FROM public.apartado_aplicaciones x WHERE x.reserva_id = r.id);
$function$;

-- Reclama TODAS las reservas de la factura en una sola operación, antes de
-- tocar la caja. La que ya está aplicada queda fuera y no se suma.
-- `p_reserva`: la que alguien retira a mano; entra aunque la factura todavía
-- no se conozca, y con ella las de su mismo pedido que van en esa factura.
-- `p_vista`: sólo dice cuánto se abonaría; no reclama nada.
CREATE OR REPLACE FUNCTION public.anticipos_reclamar(p_branch bigint, p_invoice bigint, p_credito text, p_employee uuid, p_reserva bigint DEFAULT NULL, p_vista boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_ids bigint[]; v_out json;
BEGIN
  SELECT array_agg(DISTINCT x.id) INTO v_ids FROM (
    SELECT z.reserva_id AS id FROM public.anticipos_sin_abonar(p_invoice) z WHERE p_invoice IS NOT NULL AND z.branch_id = p_branch
    UNION SELECT p_reserva WHERE p_reserva IS NOT NULL
    UNION SELECT h.id FROM public.app_reservas m
      JOIN public.app_reservas h ON h.pedido = m.pedido AND h.customer_id = m.customer_id AND h.branch_id = m.branch_id AND h.estado = 'lista'
      JOIN public.sales_invoice_items ii ON ii.invoice_id = p_invoice AND ii.erp_product_id = h.producto_id
     WHERE m.id = p_reserva AND m.pedido IS NOT NULL) x;
  IF v_ids IS NULL THEN RETURN json_build_object('ids', '[]'::json, 'reservas', '[]'::json, 'monto', 0); END IF;
  -- El bloqueo va aparte: lo que se mira después ya incluye a quien reclamó antes.
  PERFORM 1 FROM public.app_reservas WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  WITH van AS (
    SELECT r.id, r.pedido, r.producto_nombre, r.cantidad,
           round(CASE WHEN r.estado = 'retirada' THEN p.monto ELSE k.pagado END, 2) AS monto
      FROM public.app_reservas r
      CROSS JOIN LATERAL public.reserva_cuenta(r.id) k
      LEFT JOIN public.reserva_abonos_pendientes p ON p.reserva_id = r.id AND p.sales_invoice_id = p_invoice
     WHERE r.id = ANY (v_ids) AND r.branch_id = p_branch AND NOT coalesce(r.pago_prueba, false)
       AND (r.estado IN ('pendiente', 'lista') OR (r.estado = 'retirada' AND p.id IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM public.apartado_aplicaciones x WHERE x.reserva_id = r.id)
  ), con AS (SELECT * FROM van WHERE monto > 0.004),
  puestas AS (
    INSERT INTO public.apartado_aplicaciones (reserva_id, branch_id, modo, monto, credito_erp, creado_por)
    SELECT id, p_branch, 'CREDITO', monto, p_credito, p_employee FROM con WHERE NOT p_vista
    RETURNING id
  )
  SELECT json_build_object(
           'ids', (SELECT coalesce(json_agg(u.id), '[]'::json) FROM puestas u),
           'reservas', coalesce(json_agg(v.id ORDER BY v.id), '[]'::json),
           'monto', coalesce(sum(v.monto), 0),
           'codigo', CASE WHEN count(DISTINCT coalesce(v.pedido, 'R' || v.id)) = 1 AND min(v.pedido) IS NOT NULL THEN min(v.pedido)
                          ELSE left(string_agg('R-' || lpad(v.id::text, 6, '0'), ' ' ORDER BY v.id), 60) END,
           'detalle', string_agg(v.cantidad || ' ' || v.producto_nombre, ' · ' ORDER BY v.id))
    INTO v_out FROM con v;
  RETURN v_out;
END $function$;

-- El abono entró: se liga a sus reservas y se cierran las que seguían abiertas.
-- Devuelve las que no se pudieron cerrar.
CREATE OR REPLACE FUNCTION public.anticipos_abonados(p_ids bigint[], p_abono bigint, p_employee uuid)
 RETURNS text[]
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE a record; v_mal text[] := '{}';
BEGIN
  UPDATE public.apartado_aplicaciones SET abono_id = p_abono WHERE id = ANY (p_ids);
  FOR a IN SELECT r.id, r.branch_id FROM public.apartado_aplicaciones x JOIN public.app_reservas r ON r.id = x.reserva_id
            WHERE x.id = ANY (p_ids) AND r.estado IN ('pendiente', 'lista') ORDER BY r.id FOR UPDATE OF r LOOP
    BEGIN
      UPDATE public.app_reservas
         SET estado = 'retirada', cerrada_at = now(), cerrada_por = p_employee, updated_at = now(),
             pago_estado = CASE WHEN pago_estado IN ('pendiente', 'anticipo') THEN 'pagado' ELSE pago_estado END,
             pagado_at = coalesce(pagado_at, now())
       WHERE id = a.id;
      INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
      VALUES (p_employee, 'RESERVA_RETIRADA', a.id::text, jsonb_build_object('por', 'retiro', 'abono', p_abono), a.branch_id, 'ADMIN_PANEL');
    EXCEPTION WHEN OTHERS THEN
      v_mal := v_mal || ('R-' || lpad(a.id::text, 6, '0'));
    END;
  END LOOP;
  RETURN v_mal;
END $function$;

CREATE OR REPLACE FUNCTION public.anticipos_pedir_abono(p_invoice bigint, p_branch bigint)
 RETURNS bigint
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_secreto text;
BEGIN
  SELECT decrypted_secret INTO v_secreto FROM vault.decrypted_secrets WHERE name = 'fiscal_invoke_secret';
  IF v_secreto IS NULL THEN
    RAISE NOTICE 'anticipos_pedir_abono: falta fiscal_invoke_secret en la bóveda';
    RETURN NULL;
  END IF;
  RETURN net.http_post(
    url := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/aplicar-anticipo-facturado',
    body := jsonb_build_object('modo', 'factura', 'sales_invoice_id', p_invoice, 'sala', p_branch),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secreto),
    timeout_milliseconds := 120000);
END $function$;

-- Reservas pagadas, facturadas al crédito y sin su abono después de media hora:
-- porque nunca se pidió, porque la caja no lo aceptó, o porque se reclamó y no
-- quedó anotado. Un abono anulado también cuenta como que falta.
CREATE OR REPLACE FUNCTION public.reservas_pagadas_sin_abono(p_dias integer DEFAULT 2)
 RETURNS TABLE(reserva_id bigint, sales_invoice_id bigint, branch_id bigint, codigo text, desde timestamptz)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
  SELECT r.id, si.id, r.branch_id, coalesce(r.pedido, 'R-' || lpad(r.id::text, 6, '0')), t.desde
    FROM public.app_reservas r
    LEFT JOIN public.preventas pv ON pv.id = r.preventa_id AND pv.estado = 'facturada'
    LEFT JOIN public.reserva_abonos_pendientes p ON p.reserva_id = r.id
    JOIN public.sales_invoices si ON si.id = coalesce(r.venta_amarrada_id, pv.sales_invoice_id)
    LEFT JOIN public.apartado_aplicaciones a ON a.reserva_id = r.id
    LEFT JOIN public.creditos_abonos_portal b ON b.id = a.abono_id
    CROSS JOIN LATERAL (SELECT coalesce(a.created_at, p.created_at, r.cerrada_at, pv.facturada_at) AS desde) t
   WHERE r.estado IN ('pendiente', 'lista', 'retirada')
     AND t.desde BETWEEN now() - make_interval(days => p_dias) AND now() - interval '30 minutes'
     AND si.tipo_pago = 'credito' AND public.venta_valida(si.estado)
     AND NOT coalesce(r.pago_prueba, false) AND r.saldo_favor IS NULL
     AND (p.id IS NOT NULL OR coalesce(r.anticipo, 0) > 0 OR (r.pago_metodo = 'en_linea' AND r.pago_estado = 'pagado'))
     AND (a.id IS NULL OR (a.modo = 'CREDITO' AND (b.id IS NULL OR b.anulado_at IS NOT NULL)));
$function$;

-- Reponer el abono de una reserva que se cerró sin él. No toca la caja: deja
-- la reserva en la lista y la pasada (cada 3 minutos) hace el abono.
CREATE OR REPLACE FUNCTION public.reserva_abono_reponer(p_id bigint, p_monto numeric)
 RETURNS json
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE r public.app_reservas; si public.sales_invoices; v_pagado numeric;
BEGIN
  SELECT * INTO r FROM public.app_reservas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.estado <> 'retirada' THEN RAISE EXCEPTION 'Esa reserva no está retirada.'; END IF;
  IF coalesce(r.pago_prueba, false) OR r.saldo_favor IS NOT NULL THEN RAISE EXCEPTION 'Esa reserva no tiene un pago que abonar.'; END IF;
  IF EXISTS (SELECT 1 FROM public.apartado_aplicaciones a WHERE a.reserva_id = p_id) THEN RAISE EXCEPTION 'El pago de esa reserva ya se aplicó.'; END IF;
  SELECT i.* INTO si FROM public.sales_invoices i
   WHERE i.id = coalesce(r.venta_amarrada_id, (SELECT pv.sales_invoice_id FROM public.preventas pv WHERE pv.id = r.preventa_id AND pv.estado = 'facturada'));
  IF si.id IS NULL OR si.tipo_pago IS DISTINCT FROM 'credito' OR NOT public.venta_valida(si.estado) THEN
    RAISE EXCEPTION 'Esa reserva no tiene una factura al crédito.';
  END IF;
  -- Ya retirada, `pago_estado` dice «pagado» siempre: el total sólo vale si pagó en línea.
  SELECT CASE WHEN r.pago_metodo = 'en_linea' THEN k.pagado ELSE coalesce(r.anticipo, 0) END INTO v_pagado
    FROM public.reserva_cuenta(p_id) k;
  IF p_monto IS NULL OR p_monto <= 0 OR p_monto > coalesce(v_pagado, 0) + 0.004 THEN
    RAISE EXCEPTION 'El monto no puede pasar de lo pagado (%).', v_pagado;
  END IF;
  INSERT INTO public.reserva_abonos_pendientes (reserva_id, sales_invoice_id, monto, creado_por)
  VALUES (p_id, si.id, round(p_monto, 2), r.cerrada_por)
  ON CONFLICT (reserva_id) DO UPDATE SET monto = EXCLUDED.monto, sales_invoice_id = EXCLUDED.sales_invoice_id, created_at = now();
  INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
  VALUES (NULL, 'RESERVA_ABONO_POR_REPONER', p_id::text, jsonb_build_object('monto', p_monto, 'sales_invoice_id', si.id), r.branch_id, 'SYSTEM');
  RETURN json_build_object('ok', true, 'reserva', p_id, 'factura', si.erp_invoice_id, 'monto', round(p_monto, 2));
END $function$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['anticipos_sin_abonar(bigint)', 'anticipos_reclamar(bigint, bigint, text, uuid, bigint, boolean)',
    'anticipos_abonados(bigint[], bigint, uuid)', 'anticipos_pedir_abono(bigint, bigint)',
    'reservas_pagadas_sin_abono(integer)', 'reserva_abono_reponer(bigint, numeric)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || f || ' FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO service_role';
  END LOOP;
END $g$;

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
BEGIN
  -- Un envío que nunca contestó no traba la reserva para siempre.
  UPDATE public.preventas
     SET estado = CASE WHEN externo_id IS NOT NULL THEN 'viva' ELSE 'fallida' END,
         error = coalesce(error, 'el envío no terminó'), updated_at = now()
   WHERE estado = 'enviando' AND updated_at < now() - interval '10 minutes';

  -- El vale del anticipo que todavía no salió: se reintenta cada ~9 minutos
  -- durante media hora; después, se avisa una vez. Lo facturado al crédito no
  -- lleva vale: se abona al final de esta función.
  FOR a IN
    SELECT r.id, r.branch_id, r.pedido, pv.id AS pv_id, pv.facturada_at, si.tipo_pago
      FROM public.app_reservas r
      JOIN public.preventas pv ON pv.id = r.preventa_id
      LEFT JOIN public.sales_invoices si ON si.id = pv.sales_invoice_id
     WHERE pv.estado = 'facturada' AND r.estado = 'lista'
       AND pv.facturada_at > now() - interval '2 hours'
       AND si.tipo_pago IS DISTINCT FROM 'credito'
       AND NOT EXISTS (SELECT 1 FROM public.apartado_aplicaciones x WHERE x.reserva_id = r.id)
  LOOP
    v_ef := public.reserva_anticipo_solo_efectivo(a.id);
    CONTINUE WHEN v_ef IS NULL;
    v_cod := coalesce(a.pedido, 'R-' || lpad(a.id::text, 6, '0'));
    v_min := floor(extract(epoch FROM now() - a.facturada_at) / 60)::int;
    IF v_min < 30 THEN
      IF v_min >= 3 AND (v_min / 3) % 3 = 0 THEN
        PERFORM public.preventa_pedir_vale_de_anticipo(a.id, a.pv_id, a.branch_id, v_ef, v_cod);
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.notifications n
                       WHERE n.type = 'RESERVA_APP' AND n.created_at >= a.facturada_at
                         AND n.metadata->>'check_key' = 'reserva_anticipo_manual:' || a.id) THEN
      v_dest := public.destinatarios_de_reservas(a.branch_id);
      IF v_dest IS NOT NULL THEN
        PERFORM public.notify_employees(v_dest, 'RESERVA_APP', 'Reserva facturada · ' || v_cod,
          'El anticipo no se pudo aplicar solo. Termínala con «Retirar».', '/reservas',
          jsonb_build_object('check_key', 'reserva_anticipo_manual:' || a.id, 'preventa_id', a.pv_id), true, a.branch_id::int);
      END IF;
    END IF;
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
          BEGIN
            PERFORM public.preventa_pedir_vale_de_anticipo(a.id, p.id, p.branch_id, v_ef, v_cod);
            v_auto := v_auto || v_cod;
            CONTINUE;
          EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'preventa % vale del anticipo %: %', p.id, a.id, SQLERRM;
          END;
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

CREATE OR REPLACE FUNCTION public.reserva_amarrar_a_venta(p_id bigint, p_invoice_id bigint, p_anticipo_descontado boolean)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r public.app_reservas;
  v_emp uuid := public.auth_employee_id();
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_ventas json;
  v_factura text;
  v_deja_saldo boolean;
  v_saldo numeric;
  v_cod text;
  v_pagado numeric;
  v_por_abonar numeric;
BEGIN
  IF p_anticipo_descontado IS NULL THEN
    RAISE EXCEPTION 'Falta decir si en esa venta se descontó el anticipo.' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO r FROM public.app_reservas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_EXISTE'; END IF;
  IF NOT public.reserva_puede_manejar(r.branch_id) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF r.estado NOT IN ('pendiente', 'lista') THEN
    RAISE EXCEPTION 'Esta reserva ya no está abierta.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.apartado_aplicaciones a WHERE a.reserva_id = r.id) THEN
    RAISE EXCEPTION 'El anticipo de esta reserva ya se aplicó a una factura.' USING ERRCODE = 'P0001';
  END IF;

  v_ventas := public.reserva_ventas_del_producto(r);
  SELECT v->>'factura' INTO v_factura
    FROM json_array_elements(coalesce(v_ventas, '[]'::json)) v
   WHERE (v->>'invoice_id')::bigint = p_invoice_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esa venta no es de este cliente con este producto.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_reservas x WHERE x.venta_amarrada_id = p_invoice_id AND x.id <> r.id) THEN
    RAISE EXCEPTION 'Esa venta ya está amarrada a otra reserva.' USING ERRCODE = 'P0001';
  END IF;

  -- Lo pagado en línea ya es de la venta en línea; uno de PRUEBA no es dinero.
  v_deja_saldo := NOT p_anticipo_descontado AND coalesce(r.anticipo, 0) > 0
                  AND NOT (r.pago_metodo = 'en_linea' AND r.pago_estado = 'pagado')
                  AND r.saldo_favor IS NULL AND NOT coalesce(r.pago_prueba, false);

  -- Lo que pagó de verdad, leído ANTES de marcarla: después, `pago_estado`
  -- pasa a «pagado» y un anticipo parcial se leería como el total.
  SELECT k.pagado INTO v_pagado FROM public.reserva_cuenta(r.id) k;

  UPDATE public.app_reservas
     SET estado = 'retirada', cerrada_at = now(), cerrada_por = v_emp, updated_at = now(),
         venta_amarrada_id = p_invoice_id,
         pago_estado = CASE WHEN pago_estado IN ('pendiente', 'anticipo') THEN 'pagado' ELSE pago_estado END,
         pagado_at = coalesce(pagado_at, now()),
         saldo_favor = CASE WHEN v_deja_saldo THEN anticipo ELSE saldo_favor END,
         saldo_favor_vence = CASE WHEN v_deja_saldo THEN v_hoy + public.saldo_favor_dias() ELSE saldo_favor_vence END,
         saldo_favor_origen = CASE WHEN v_deja_saldo THEN 'anticipo' ELSE saldo_favor_origen END
   WHERE id = p_id
  RETURNING saldo_favor INTO v_saldo;

  -- La venta salió al crédito y lo pagado no quedó como saldo a favor: se abona
  -- a esa factura (2026-12-26). Sin esto el cliente aparece debiendo lo que ya
  -- pagó. Lo hace `preventas_cerrar_facturadas`, en un abono por factura.
  IF NOT v_deja_saldo AND r.saldo_favor IS NULL AND NOT coalesce(r.pago_prueba, false) AND coalesce(v_pagado, 0) > 0.004
     AND EXISTS (SELECT 1 FROM public.sales_invoices si WHERE si.id = p_invoice_id AND si.tipo_pago = 'credito') THEN
    INSERT INTO public.reserva_abonos_pendientes (reserva_id, sales_invoice_id, monto, creado_por)
    VALUES (r.id, p_invoice_id, round(v_pagado, 2), v_emp)
    ON CONFLICT (reserva_id) DO NOTHING
    RETURNING monto INTO v_por_abonar;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
  VALUES (v_emp, 'RESERVA_RETIRADA', r.id::text,
          jsonb_build_object('por', 'venta_en_caja', 'sales_invoice_id', p_invoice_id, 'factura', v_factura,
                             'anticipo_descontado', p_anticipo_descontado,
                             'saldo_favor', CASE WHEN v_deja_saldo THEN v_saldo END,
                             'por_abonar', v_por_abonar),
          r.branch_id, 'ADMIN_PANEL');

  IF r.origen = 'app' THEN
    v_cod := coalesce(r.pedido, 'R-' || lpad(r.id::text, 6, '0'));
    INSERT INTO public.app_cliente_avisos (customer_id, tipo, ref, titulo, cuerpo, url)
    VALUES (r.customer_id, 'reserva', 'base:retirada:' || v_cod, '¡Gracias por tu compra!',
            r.producto_nombre || ' ya es tuyo. Tu reserva quedó entregada.', '/reservas')
    ON CONFLICT (customer_id, tipo, ref) DO NOTHING;
  END IF;

  RETURN json_build_object('ok', true, 'factura', v_factura, 'saldo_favor', CASE WHEN v_deja_saldo THEN v_saldo END,
                           'por_abonar', v_por_abonar);
END;
$function$;

CREATE OR REPLACE FUNCTION public.credito_detalle(p_id bigint)
 RETURNS json
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
    SELECT json_build_object(
        'credito', to_json(x),
        'compra', COALESCE((
            SELECT json_agg(to_json(r) ORDER BY r.linea_num, r.id)
            FROM (
                SELECT it.id, it.linea_num, it.descripcion, it.cantidad, it.presentacion,
                       it.precio_unitario, it.total_linea, it.lote, it.fecha_vencimiento
                FROM public.sales_invoice_items it
                JOIN public.sales_invoices si ON si.id = it.invoice_id
                WHERE si.erp_invoice_id = x.factura_erp
            ) r
        ), '[]'::json),
        'abonos', COALESCE((
            SELECT json_agg(to_json(b) ORDER BY b.created_at DESC)
            FROM (
                SELECT ab.id, ab.monto, ab.forma, ab.documento, ab.created_at,
                       ab.saldo_antes, ab.saldo_despues, ab.anulado_at,
                       ab.comprobante_url, ab.pos_proveedor, ab.fecha_documento,
                       ab.pago_id, ab.erp_abono_id, ab.detalle,
                       ab.abonado_por, e.name AS cobrado_por
                FROM public.creditos_abonos_portal ab
                LEFT JOIN public.employees e ON e.id = ab.abonado_por
                WHERE ab.branch_id = x.branch_id AND ab.credito_erp = x.credito
            ) b
        ), '[]'::json)
    )
    FROM (
        SELECT c.id, c.branch_id, b.name AS sala,
               c.credito_erp AS credito, c.factura_erp, c.numero_doc AS documento,
               c.tipo_doc, c.fecha, c.cliente, c.total, c.abonado, c.saldo, c.estado,
               c.customer_id, c.vendedor_id, v.name AS vendedor,
               c.vencio_el, c.pagado_el, c.ultimo_abono_el,
               (current_date - c.fecha)::integer AS dias
        FROM public.creditos_de_clientes c
        JOIN public.branches b ON b.id = c.branch_id
        LEFT JOIN public.employees v ON v.id = c.vendedor_id
        WHERE c.id = p_id
    ) x;
$function$;
