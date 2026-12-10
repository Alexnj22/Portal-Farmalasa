SET lock_timeout = '5s';
-- jsonb-agg: resumen_sala_preparar ya lo tenía (definición viva) y agrega una fila por sucursal, 6.
-- Anulación y cambio de pago sin autorización (decisión del usuario,
-- 2026-12-10: «así no me llegan tantas solicitudes»).
--
-- `solicitud_se_aplica_sola` es el JUEZ, uno: lo pregunta el navegador antes
-- de crear la solicitud y lo vuelve a preguntar `aplicar-solicitud-facturacion`
-- antes de tocar la factura (con `p_excluir` = la solicitud misma).
--   · ANULACIÓN: consumidor final (COF), venta válida, emitida hace 3 días
--     calendario o menos con la hora de El Salvador (lunes → hasta el jueves
--     inclusive), del mes en curso, y la persona lleva menos de 3 anulaciones
--     sin autorización hoy. CCF, más de 3 días o la 4.ª del día → autorización.
--   · CAMBIO DE PAGO: con la foto del comprobante (`comprobante_url`) y nunca
--     hacia crédito, del mes en curso.
-- La solicitud se sigue creando y queda en el historial y en audit_logs;
-- nace con aprobador = quien la pide (así no avisa a nadie) y
-- `aplicada_sola: true`. Sin aviso por anulación: el resumen del día
-- siguiente de cada sucursal dice cuántas fueron y quién las hizo.
--
-- `cancelar_solicitud_aplicada_sola`: si la aplicación falla, la propia
-- persona la cancela y el navegador la vuelve a pedir por el camino normal
-- (que sí avisa a quien autoriza).

CREATE OR REPLACE FUNCTION public.solicitud_se_aplica_sola(p_tipo text, p_metadata jsonb, p_employee uuid DEFAULT NULL, p_excluir uuid DEFAULT NULL)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE
  v_emp uuid := coalesce((SELECT public.auth_employee_id()), p_employee);
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  f record;
  n int;
BEGIN
  IF v_emp IS NULL THEN RETURN json_build_object('sola', false, 'motivo', 'sin_persona'); END IF;
  IF p_tipo NOT IN ('ANNULMENT_REQUEST', 'PAYMENT_CHANGE_REQUEST') THEN
    RETURN json_build_object('sola', false, 'motivo', 'tipo');
  END IF;
  SELECT id, tipo_documento, estado, fecha INTO f FROM public.sales_invoices
   WHERE id = nullif(p_metadata->>'invoice_id', '')::bigint;
  IF NOT FOUND THEN RETURN json_build_object('sola', false, 'motivo', 'sin_factura'); END IF;
  IF date_trunc('month', f.fecha) <> date_trunc('month', v_hoy) THEN
    RETURN json_build_object('sola', false, 'motivo', 'mes_anterior');
  END IF;

  IF p_tipo = 'ANNULMENT_REQUEST' THEN
    IF f.tipo_documento <> 'COF' THEN RETURN json_build_object('sola', false, 'motivo', 'no_es_consumidor_final'); END IF;
    IF NOT public.venta_valida(f.estado) THEN RETURN json_build_object('sola', false, 'motivo', 'ya_anulada'); END IF;
    IF v_hoy - f.fecha > 3 THEN RETURN json_build_object('sola', false, 'motivo', 'mas_de_3_dias'); END IF;
    SELECT count(*) INTO n FROM public.approval_requests r
     WHERE r.employee_id = v_emp AND r.type = 'ANNULMENT_REQUEST' AND r.status IN ('APPROVED', 'PENDING')
       AND (r.metadata->>'aplicada_sola') = 'true'
       AND (r.created_at AT TIME ZONE 'America/El_Salvador')::date = v_hoy
       AND r.id IS DISTINCT FROM p_excluir;
    IF n >= 3 THEN RETURN json_build_object('sola', false, 'motivo', 'tope_del_dia'); END IF;
    RETURN json_build_object('sola', true, 'quedan', 3 - n - 1);
  END IF;

  IF coalesce(btrim(p_metadata->>'comprobante_url'), '') = '' THEN
    RETURN json_build_object('sola', false, 'motivo', 'sin_comprobante');
  END IF;
  IF lower(coalesce(p_metadata->>'new_pago', '')) = 'credito' THEN
    RETURN json_build_object('sola', false, 'motivo', 'a_credito');
  END IF;
  RETURN json_build_object('sola', true);
END $$;
REVOKE EXECUTE ON FUNCTION public.solicitud_se_aplica_sola(text, jsonb, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.solicitud_se_aplica_sola(text, jsonb, uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cancelar_solicitud_aplicada_sola(p_request uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE n int;
BEGIN
  UPDATE public.approval_requests
     SET status = 'CANCELLED', approver_note = 'No se pudo aplicar sola: se pidió con autorización.'
   WHERE id = p_request AND status = 'PENDING'
     AND employee_id = (SELECT public.auth_employee_id()) AND approver_id = employee_id
     AND (metadata->>'aplicada_sola') = 'true';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;
REVOKE EXECUTE ON FUNCTION public.cancelar_solicitud_aplicada_sola(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancelar_solicitud_aplicada_sola(uuid) TO authenticated, service_role;

-- El resumen del día siguiente: una novedad más por sucursal con las
-- anulaciones que se aplicaron sin autorización, cuántas y quién.
CREATE OR REPLACE FUNCTION public.resumen_sala_anulaciones_solas(p_branch bigint, p_fecha date)
RETURNS jsonb LANGUAGE sql STABLE
SET search_path = public, extensions AS $$
  WITH a AS (
    SELECT e.first_names, e.last_names, e.name, count(*) n
      FROM public.approval_requests r JOIN public.employees e ON e.id = r.employee_id
     WHERE r.type = 'ANNULMENT_REQUEST' AND r.status = 'APPROVED'
       AND (r.metadata->>'aplicada_sola') = 'true'
       AND nullif(r.metadata->>'branch_id', '')::bigint = p_branch
       AND (r.created_at AT TIME ZONE 'America/El_Salvador')::date = p_fecha
     GROUP BY 1, 2, 3)
  SELECT CASE WHEN count(*) = 0 THEN NULL ELSE jsonb_build_object(
    'clave', 'anulaciones_solas', 'nivel', 'media', 'buena', false,
    'texto', CASE WHEN sum(n) = 1 THEN 'Se anuló 1 factura sin autorización: ' ELSE 'Se anularon ' || sum(n) || ' facturas sin autorización: ' END
             || string_agg(initcap(lower(coalesce(split_part(btrim(first_names), ' ', 1) || ' ' || split_part(btrim(last_names), ' ', 1), name)))
                           || ' (' || n || ')', ', ' ORDER BY n DESC) || '.') END
  FROM a;
$$;
REVOKE EXECUTE ON FUNCTION public.resumen_sala_anulaciones_solas(bigint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resumen_sala_anulaciones_solas(bigint, date) TO service_role;

CREATE OR REPLACE FUNCTION public.resumen_sala_preparar(p_fecha date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_f date := coalesce(p_fecha, (now() AT TIME ZONE 'America/El_Salvador')::date - 1);
    v_b record; v_ind jsonb; v_nov jsonb; v_anul jsonb;
BEGIN
    FOR v_b IN SELECT m.branch_id, b.name FROM public.erp_sucursal_map m
                 JOIN public.branches b ON b.id = m.branch_id WHERE NOT m.es_bodega ORDER BY b.name LOOP
        v_ind := public.resumen_sala_indicadores(v_b.branch_id, v_f);
        CONTINUE WHEN v_ind IS NULL;
        v_nov := public.resumen_sala_novedades(v_b.branch_id, v_ind);
        -- Anulaciones sin autorización (2026-12-10): siempre se dicen.
        v_anul := public.resumen_sala_anulaciones_solas(v_b.branch_id, v_f);
        IF v_anul IS NOT NULL THEN v_nov := coalesce(v_nov, '[]'::jsonb) || jsonb_build_array(v_anul); END IF;
        INSERT INTO public.resumen_sala_diario (branch_id, fecha, indicadores, novedades, texto, redactado, redactado_at)
        VALUES (v_b.branch_id, v_f, v_ind, v_nov,
                CASE WHEN jsonb_array_length(v_nov) = 0 THEN 'Sin novedades.' END,
                CASE WHEN jsonb_array_length(v_nov) = 0 THEN 'sin_novedades' END,
                CASE WHEN jsonb_array_length(v_nov) = 0 THEN now() END)
        ON CONFLICT (branch_id, fecha) DO UPDATE
           SET indicadores = EXCLUDED.indicadores, novedades = EXCLUDED.novedades,
               texto = EXCLUDED.texto, redactado = EXCLUDED.redactado, redactado_at = EXCLUDED.redactado_at;
    END LOOP;

    RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'sala', b.name, 'fecha', r.fecha,
                                                         'feriado', r.indicadores->>'feriado', 'novedades', r.novedades))
                       FROM public.resumen_sala_diario r JOIN public.branches b ON b.id = r.branch_id
                      WHERE r.fecha = v_f AND r.redactado IS NULL), '[]'::jsonb);
END;
$function$;
