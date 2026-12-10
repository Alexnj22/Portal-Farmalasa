SET lock_timeout = '5s';
-- Salidas de caja menores de $25 pasan solas (decisión del usuario,
-- 2026-12-10: «así no me llegan tantas solicitudes»). Medido en 30 días: 85
-- autorizaciones de movimientos sin comprobante, 100% aprobadas, espera
-- mediana 17 min y 14 h en el 10% más lento.
--
-- La solicitud se sigue creando —queda en el historial y en audit_logs con
-- el resto—, pero nace APROBADA con la nota de la regla, el movimiento queda
-- APROBADA y a quien autoriza le llega un aviso a la campana (sin push: es
-- para enterarse, no para actuar). Sólo SALIDA en efectivo y nunca un reenvío
-- de algo que alguien ya rechazó. Las entradas, la carga de inventario, el
-- cambio de movimiento y el abono siguen con autorización.
--
-- `avisar_solicitud_aplicada_sola` es la pieza común: la usan también la
-- anulación y el cambio de pago que se aplican sin autorización.

CREATE OR REPLACE FUNCTION public.avisar_solicitud_aplicada_sola(p_request uuid, p_texto text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE
  r public.approval_requests%ROWTYPE;
  v_base text;
  v_quien text;
BEGIN
  SELECT * INTO r FROM public.approval_requests WHERE id = p_request;
  IF NOT FOUND THEN RETURN; END IF;
  v_base := CASE WHEN public.es_solicitud_operativa(r.type) THEN '/requests' ELSE '/requests-personales' END;
  SELECT name INTO v_quien FROM public.employees WHERE id = r.employee_id;
  INSERT INTO public.notifications (recipient_id, type, title, body, link, metadata, branch_id, created_by)
  SELECT e.id, 'REQUEST_AUTO_APPLIED', 'Se aplicó sin autorización',
         coalesce(v_quien, 'Un empleado') || ': ' || p_texto,
         v_base || '?solicitud=' || r.id,
         jsonb_build_object('request_id', r.id, 'request_type', r.type, 'correlativo', r.metadata->>'correlativo'),
         nullif(r.metadata->>'branch_id', '')::integer, r.employee_id
    FROM public.employees e
   WHERE e.status = 'ACTIVO' AND e.id <> r.employee_id
     AND public.puede_aprobar_modulo(e.id, public.modulo_de_notificacion(r.type));
END $$;
REVOKE EXECUTE ON FUNCTION public.avisar_solicitud_aplicada_sola(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.avisar_solicitud_aplicada_sola(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.caja_ingreso_pedir_autorizacion(p_movimiento bigint, p_pide uuid, p_nota text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_mov public.caja_movimientos_portal%ROWTYPE;
  v_sol uuid;
  v_sola boolean;
BEGIN
  SELECT * INTO v_mov FROM public.caja_movimientos_portal WHERE id = p_movimiento FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ese movimiento no existe.'; END IF;
  IF v_mov.anulado_at IS NOT NULL THEN RAISE EXCEPTION 'Ese movimiento está anulado.'; END IF;
  IF v_mov.forma_pago = 'EFECTIVO' AND NOT EXISTS (
       SELECT 1 FROM public.caja_tipos_movimiento t
        WHERE t.codigo = v_mov.tipo_codigo AND t.sin_comprobante_autoriza) THEN
    RAISE EXCEPTION 'Ese movimiento en efectivo no necesita autorización.';
  END IF;
  IF v_mov.autorizacion IN ('PENDIENTE', 'APROBADA') THEN
    RAISE EXCEPTION 'Ese movimiento ya está %.', CASE v_mov.autorizacion WHEN 'PENDIENTE' THEN 'esperando autorización' ELSE 'autorizado' END;
  END IF;

  -- Menos de $25, salida en efectivo, y nadie la rechazó antes: pasa sola.
  v_sola := v_mov.tipo = 'SALIDA' AND v_mov.forma_pago = 'EFECTIVO' AND v_mov.monto < 25
            AND v_mov.autorizacion IS DISTINCT FROM 'RECHAZADA';

  INSERT INTO public.approval_requests (type, employee_id, status, note, approver_note, metadata)
  VALUES ('CAJA_INGRESO_AUTORIZACION', p_pide, CASE WHEN v_sola THEN 'APPROVED' ELSE 'PENDING' END,
          nullif(btrim(coalesce(p_nota, '')), ''),
          CASE WHEN v_sola THEN 'Aplicada sin autorización: salida menor de $25 (regla del 2026-12-10).' END,
          jsonb_build_object(
            'movimiento_portal', v_mov.id, 'branch_id', v_mov.branch_id,
            'fecha', v_mov.fecha, 'monto', v_mov.monto, 'forma_pago', v_mov.forma_pago,
            'sentido', v_mov.tipo,
            'concepto', v_mov.concepto, 'detalle', v_mov.detalle,
            'tipo_codigo', v_mov.tipo_codigo, 'foto_url', v_mov.foto_url,
            'numero_boleta', v_mov.numero_boleta,
            'comprobante_total', v_mov.comprobante_total,
            'reenvio', v_mov.autorizacion = 'RECHAZADA',
            'rechazo_anterior', CASE WHEN v_mov.autorizacion = 'RECHAZADA' THEN v_mov.autorizacion_nota END,
            'aplicada_sola', v_sola))
  RETURNING id INTO v_sol;

  IF v_sola THEN
    UPDATE public.caja_movimientos_portal
       SET autorizacion = 'APROBADA', autorizacion_solicitud = v_sol,
           autorizacion_por = NULL, autorizacion_at = now(),
           autorizacion_nota = 'Menor de $25: pasó sin autorización.', updated_at = now()
     WHERE id = v_mov.id;
    PERFORM public.avisar_solicitud_aplicada_sola(v_sol,
      'salida sin comprobante de $' || to_char(v_mov.monto, 'FM999,990.00')
      || coalesce(' · ' || nullif(btrim(coalesce(v_mov.detalle, v_mov.concepto, '')), ''), '')
      || coalesce(' · ' || nullif(btrim(coalesce(p_nota, '')), ''), '') || '.');
  ELSE
    UPDATE public.caja_movimientos_portal
       SET autorizacion = 'PENDIENTE', autorizacion_solicitud = v_sol,
           autorizacion_por = NULL, autorizacion_at = NULL, updated_at = now()
     WHERE id = v_mov.id;
  END IF;
  RETURN v_sol;
END $function$;
