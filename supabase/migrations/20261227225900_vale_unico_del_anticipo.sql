-- UN SOLO VALE por los anticipos en efectivo que van en la misma factura.
--
-- El cliente que retira dos encargos pagados en efectivo dentro de una factura
-- generaba dos vales. Un vale puede aplicar ahora varios: cada reserva o
-- encargo tiene su fila en `apartado_aplicaciones` (sus índices únicos siguen
-- siendo el freno contra dos vales) y todas comparten el mismo movimiento.
-- Con uno solo no cambia nada: `apartado_aplicacion_registrar` queda igual.
SET lock_timeout = '5s';

-- Lo que el mismo cliente tiene ADEMÁS listo en esa sucursal, pagado todo en
-- efectivo y sin aplicar. Vacío si lo que se retira no va por vale.
CREATE OR REPLACE FUNCTION public.apartado_juntos(p_branch_id bigint, p_apartado jsonb)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v json; w json; x record; v_otros json[] := '{}';
BEGIN
  -- El permiso y la sucursal los comprueba `apartado_para_retirar`.
  v := public.apartado_para_retirar(p_branch_id, p_apartado);
  IF v->>'tipo' NOT IN ('reserva', 'encargo') OR NOT public.apartado_va_por_vale(v) THEN RETURN '[]'::json; END IF;
  FOR x IN
    SELECT 1 AS orden, r.id, jsonb_build_object('reserva_id', r.id) AS ref
      FROM public.app_reservas r
      LEFT JOIN public.preventas pv ON pv.id = r.preventa_id AND pv.estado = 'facturada'
      LEFT JOIN public.sales_invoices si ON si.id = pv.sales_invoice_id
     WHERE r.customer_id = (v->>'customer_id')::bigint AND r.branch_id = p_branch_id AND r.estado = 'lista'
       -- Facturada al crédito: eso se abona, no lleva vale.
       AND si.tipo_pago IS DISTINCT FROM 'credito'
       AND r.id IS DISTINCT FROM (p_apartado->>'reserva_id')::bigint
    UNION ALL
    SELECT 2, e.id, jsonb_build_object('encargo_id', e.id)
      FROM public.app_encargos e
     WHERE e.customer_id = (v->>'customer_id')::bigint AND e.branch_id = p_branch_id AND e.estado = 'listo'
       AND e.reserva_id IS NULL
       AND e.id IS DISTINCT FROM (p_apartado->>'encargo_id')::bigint
     ORDER BY 1, 2
  LOOP
    w := public.apartado_para_retirar(p_branch_id, x.ref);
    IF public.apartado_va_por_vale(w) THEN v_otros := v_otros || w; END IF;
  END LOOP;
  RETURN array_to_json(v_otros);
END $function$;

-- ¿Lo que dice `apartado_para_retirar` se aplica con un vale? Listo, sin
-- aplicar, y todo lo pagado en efectivo de la caja.
CREATE OR REPLACE FUNCTION public.apartado_va_por_vale(p json)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce((p->>'listo')::boolean, false) AND NOT coalesce((p->>'prueba')::boolean, false)
     AND p->>'aplicado' IS NULL
     AND (p->>'efectivo')::numeric > 0.004 AND (p->>'otras_formas')::numeric <= 0.004 AND (p->>'en_linea')::numeric <= 0.004;
$function$;

-- Reclama TODOS en una sola operación, antes de tocar la caja: o quedan todos
-- con este movimiento, o ninguno.
CREATE OR REPLACE FUNCTION public.apartados_reclamar_vale(
  p_branch_id bigint, p_movimiento bigint, p_apartados jsonb, p_monto numeric, p_employee uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v json; x jsonb; v_cliente text; v_total numeric := 0; v_n int := 0; v_partes jsonb := '[]'::jsonb;
BEGIN
  PERFORM 1 FROM public.caja_movimientos_portal
    WHERE id = p_movimiento AND branch_id = p_branch_id AND tipo_codigo = 'APLICA_ANTICIPO' AND anulado_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ese vale no está vivo.'; END IF;
  -- Siempre en el mismo orden: dos personas retirando lo mismo no se traban.
  PERFORM 1 FROM public.app_reservas
    WHERE id IN (SELECT (y->>'reserva_id')::bigint FROM jsonb_array_elements(p_apartados) y WHERE y ? 'reserva_id') ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.app_encargos
    WHERE id IN (SELECT (y->>'encargo_id')::bigint FROM jsonb_array_elements(p_apartados) y WHERE y ? 'encargo_id') ORDER BY id FOR UPDATE;
  FOR x IN SELECT * FROM jsonb_array_elements(p_apartados) LOOP
    IF NOT (x ? 'reserva_id' OR x ? 'encargo_id') THEN RAISE EXCEPTION 'Falta qué se retira.'; END IF;
    v := public.apartado_para_retirar(p_branch_id, x);
    IF NOT public.apartado_va_por_vale(v) THEN RAISE EXCEPTION '% ya no se puede aplicar con este vale.', v->>'codigo'; END IF;
    IF v_n = 0 THEN v_cliente := v->>'customer_id';
    ELSIF v->>'customer_id' IS DISTINCT FROM v_cliente THEN RAISE EXCEPTION '% es de otro cliente.', v->>'codigo'; END IF;
    INSERT INTO public.apartado_aplicaciones (reserva_id, encargo_id, branch_id, modo, monto, movimiento_id, creado_por)
    VALUES ((x->>'reserva_id')::bigint, (x->>'encargo_id')::bigint, p_branch_id, 'VALE', (v->>'efectivo')::numeric, p_movimiento, p_employee);
    v_n := v_n + 1;
    v_total := v_total + (v->>'efectivo')::numeric;
    v_partes := v_partes || jsonb_build_array(x || jsonb_build_object('codigo', v->>'codigo', 'monto', (v->>'efectivo')::numeric));
  END LOOP;
  IF v_n = 0 OR abs(v_total - p_monto) > 0.004 THEN RAISE EXCEPTION 'El vale no suma lo que dejaron en efectivo.'; END IF;
  -- Qué llevó el vale, aunque después se anule y se suelte.
  UPDATE public.caja_movimientos_portal
     SET apartado_previo = jsonb_build_object('modo', 'vale', 'partes', v_partes), updated_at = now()
   WHERE id = p_movimiento;
  RETURN json_build_object('cuantos', v_n, 'monto', v_total);
END $function$;

-- El vale salió: todo lo que lleva queda entregado. Lo que no se pueda marcar
-- no frena a los demás; vuelve en la lista para decirlo.
CREATE OR REPLACE FUNCTION public.apartados_entregar_vale(p_movimiento bigint, p_employee uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE a record; v_ref jsonb; v_no jsonb := '[]'::jsonb;
BEGIN
  FOR a IN
    SELECT p.reserva_id, p.encargo_id, p.saldo_uso_id
      FROM public.apartado_aplicaciones p
      LEFT JOIN public.app_reservas r ON r.id = p.reserva_id
      LEFT JOIN public.app_encargos e ON e.id = p.encargo_id
      LEFT JOIN public.saldo_favor_usos u ON u.id = p.saldo_uso_id
     WHERE p.movimiento_id = p_movimiento
       AND coalesce(r.estado, '') <> 'retirada' AND coalesce(e.estado, '') <> 'entregado' AND coalesce(u.estado, '') <> 'aplicado'
     ORDER BY p.reserva_id, p.encargo_id
  LOOP
    v_ref := CASE WHEN a.reserva_id IS NOT NULL THEN jsonb_build_object('reserva_id', a.reserva_id)
                  WHEN a.encargo_id IS NOT NULL THEN jsonb_build_object('encargo_id', a.encargo_id)
                  ELSE jsonb_build_object('saldo_uso_id', a.saldo_uso_id) END;
    BEGIN
      PERFORM public.apartado_marcar_entregado(v_ref, p_employee);
    EXCEPTION WHEN OTHERS THEN
      v_no := v_no || jsonb_build_array(jsonb_build_object(
        'codigo', CASE WHEN a.reserva_id IS NOT NULL THEN 'R-' || lpad(a.reserva_id::text, 6, '0')
                       WHEN a.encargo_id IS NOT NULL THEN 'E-' || lpad(a.encargo_id::text, 6, '0') ELSE 'saldo' END,
        'error', SQLERRM));
    END;
  END LOOP;
  RETURN json_build_object('sin_entregar', v_no);
END $function$;

-- Se anuló el vale: lo que llevaba se suelta y vuelve a quedar listo, con lo
-- pagado como estaba. Sólo sobre un vale YA anulado.
CREATE OR REPLACE FUNCTION public.apartado_vale_deshacer(p_movimiento bigint, p_employee uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE m public.caja_movimientos_portal; a record; r public.app_reservas; e public.app_encargos; k record; v_total numeric; v_n int := 0;
BEGIN
  SELECT * INTO m FROM public.caja_movimientos_portal WHERE id = p_movimiento FOR UPDATE;
  IF NOT FOUND OR m.tipo_codigo IS DISTINCT FROM 'APLICA_ANTICIPO' OR m.anulado_at IS NULL THEN RETURN 0; END IF;
  PERFORM 1 FROM public.app_reservas WHERE id IN (SELECT reserva_id FROM public.apartado_aplicaciones WHERE movimiento_id = m.id) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.app_encargos WHERE id IN (SELECT encargo_id FROM public.apartado_aplicaciones WHERE movimiento_id = m.id) ORDER BY id FOR UPDATE;
  FOR a IN SELECT id, reserva_id, encargo_id FROM public.apartado_aplicaciones
            WHERE movimiento_id = m.id AND modo = 'VALE' AND saldo_uso_id IS NULL ORDER BY reserva_id, encargo_id
  LOOP
    DELETE FROM public.apartado_aplicaciones WHERE id = a.id;
    v_n := v_n + 1;
    IF a.reserva_id IS NOT NULL THEN
      SELECT * INTO r FROM public.app_reservas WHERE id = a.reserva_id;
      CONTINUE WHEN r.estado IS DISTINCT FROM 'retirada';
      SELECT * INTO k FROM public.reserva_cuenta(r.id);
      UPDATE public.app_reservas
         SET estado = 'lista', cerrada_at = NULL, cerrada_por = NULL, updated_at = now(),
             pago_estado = CASE WHEN coalesce(r.anticipo, 0) >= k.total - 0.004 THEN 'pagado' ELSE 'anticipo' END,
             -- La entrega la puso con su misma hora: entonces no tenía.
             pagado_at = CASE WHEN r.pagado_at = r.cerrada_at THEN NULL ELSE r.pagado_at END
       WHERE id = r.id;
      -- Su plazo de antes, y nunca menos de dos días: que no venza esa noche.
      UPDATE public.app_reservas SET vence_at = greatest(coalesce(r.vence_at, now()), now() + interval '2 days') WHERE id = r.id;
      INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
      VALUES (p_employee, 'RESERVA_VUELVE_A_LISTA', r.id::text, jsonb_build_object('por', 'vale anulado', 'movimiento', m.id), r.branch_id, 'ADMIN_PANEL');
    ELSE
      SELECT * INTO e FROM public.app_encargos WHERE id = a.encargo_id;
      CONTINUE WHEN e.estado IS DISTINCT FROM 'entregado';
      v_total := round(coalesce(e.anticipo, e.precio_unitario * e.cantidad, 0), 2);
      UPDATE public.app_encargos
         SET estado = 'listo', cerrado_at = NULL, updated_at = now(),
             pago_estado = CASE WHEN e.abonado IS NULL OR e.abonado >= v_total - 0.004 THEN 'pagado' ELSE 'anticipo' END,
             pagado_at = CASE WHEN e.pagado_at = e.cerrado_at THEN NULL ELSE e.pagado_at END
       WHERE id = e.id;
      INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
      VALUES (p_employee, 'ENCARGO_VUELVE_A_LISTO', e.id::text, jsonb_build_object('por', 'vale anulado', 'movimiento', m.id), e.branch_id, 'ADMIN_PANEL');
    END IF;
  END LOOP;
  RETURN v_n;
END $function$;

-- El pedido del vale que hace la base sola, con todas las reservas de la factura.
CREATE OR REPLACE FUNCTION public.preventa_pedir_vale_de_anticipos(p_reservas bigint[], p_preventa bigint, p_branch bigint, p_monto numeric, p_codigo text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_secreto text;
BEGIN
  IF cardinality(p_reservas) = 1 THEN
    RETURN public.preventa_pedir_vale_de_anticipo(p_reservas[1], p_preventa, p_branch, p_monto, p_codigo);
  END IF;
  SELECT decrypted_secret INTO v_secreto FROM vault.decrypted_secrets WHERE name = 'fiscal_invoke_secret';
  IF v_secreto IS NULL THEN
    RAISE NOTICE 'preventa_pedir_vale_de_anticipos: falta fiscal_invoke_secret en la bóveda';
    RETURN NULL;
  END IF;
  RETURN net.http_post(
    url := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/aplicar-anticipo-facturado',
    body := jsonb_build_object('reserva_id', p_reservas[1], 'reservas', to_jsonb(p_reservas), 'preventa_id', p_preventa,
                               'sala', p_branch, 'monto', p_monto, 'codigo', p_codigo),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secreto),
    timeout_milliseconds := 120000);
END $function$;

REVOKE EXECUTE ON FUNCTION public.apartado_juntos(bigint, jsonb), public.apartado_va_por_vale(json),
  public.apartados_reclamar_vale(bigint, bigint, jsonb, numeric, uuid), public.apartados_entregar_vale(bigint, uuid),
  public.apartado_vale_deshacer(bigint, uuid), public.preventa_pedir_vale_de_anticipos(bigint[], bigint, bigint, numeric, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apartado_juntos(bigint, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apartado_va_por_vale(json),
  public.apartados_reclamar_vale(bigint, bigint, jsonb, numeric, uuid), public.apartados_entregar_vale(bigint, uuid),
  public.apartado_vale_deshacer(bigint, uuid), public.preventa_pedir_vale_de_anticipos(bigint[], bigint, bigint, numeric, text)
  TO service_role;
