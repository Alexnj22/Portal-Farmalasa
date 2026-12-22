-- Cerrar a mano un cobro de crédito en duda, en UNA transacción (Revisión,
-- 2026-12-21). Antes eran llamadas sueltas de creditos-erp: si la última
-- fallaba, el envío quedaba soltado sin su motivo en audit_logs. Ahora o queda
-- todo —el cierre, los abonos anotados, la solicitud y la auditoría— o nada.
--
-- El resultado se guarda en la auditoría (`details.resultado`): si la respuesta
-- se pierde en el camino, el reintento contesta lo mismo, con lo que faltó.
--
-- p_visto = el `tomado_at` (o `updated_at`) que leyó quien decide. Si cambió,
-- no se toca nada: {ok:false, codigo:'CAMBIO'}.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.creditos_cerrar_a_mano(
  p_clase text, p_id text, p_visto timestamptz, p_decision text, p_quien uuid, p_motivo text,
  p_resultado jsonb, p_detalle jsonb,
  p_filas jsonb DEFAULT '[]', p_respuesta jsonb DEFAULT NULL,
  p_solicitud uuid DEFAULT NULL, p_cierre jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE
  v_branch bigint;
  v_resultado jsonb := p_resultado;
  v_n integer;
BEGIN
  IF length(btrim(coalesce(p_motivo, ''))) < 10 THEN RAISE EXCEPTION 'MOTIVO_CORTO'; END IF;

  IF p_clase = 'cobro_credito' AND p_decision = 'no_entro' THEN
    DELETE FROM public.creditos_cobro_envios
     WHERE clave = p_id AND estado = 'en_curso' AND tomado_at = p_visto
     RETURNING branch_id INTO v_branch;
  ELSIF p_clase = 'cobro_credito' AND p_decision = 'entro' THEN
    UPDATE public.creditos_cobro_envios SET estado = 'hecho', terminado_at = now(), respuesta = p_respuesta
     WHERE clave = p_id AND estado = 'en_curso' AND tomado_at = p_visto
     RETURNING branch_id INTO v_branch;
  ELSIF p_clase = 'abonos_mostrador' THEN
    UPDATE public.cobro_kiosco_cobros SET respuestas = p_respuesta, updated_at = now()
     WHERE id = p_id::bigint AND estado = 'finalizada' AND respuestas ? 'abonos_en_curso' AND updated_at = p_visto
     RETURNING branch_id INTO v_branch;
  ELSE
    RAISE EXCEPTION 'DECISION_INVALIDA';
  END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'codigo', 'CAMBIO'); END IF;

  INSERT INTO public.creditos_abonos_portal
    (branch_id, credito_erp, factura_erp, cliente, monto, forma, documento, saldo_antes, saldo_despues,
     abonado_por, created_at, erp_abono_id, comprobante_url, lectura, fecha_documento, pos_proveedor)
  SELECT v_branch, f.credito_erp, f.factura_erp, coalesce(f.cliente, ''), f.monto, f.forma, f.documento, f.saldo_antes, f.saldo_despues,
         f.abonado_por, f.created_at, f.erp_abono_id, f.comprobante_url, f.lectura, f.fecha_documento, f.pos_proveedor
    FROM jsonb_to_recordset(coalesce(p_filas, '[]'::jsonb)) AS f(
      credito_erp text, factura_erp text, cliente text, monto numeric, forma text, documento text,
      saldo_antes numeric, saldo_despues numeric, abonado_por uuid, created_at timestamptz, erp_abono_id text,
      comprobante_url text, lectura jsonb, fecha_documento date, pos_proveedor text);

  IF p_solicitud IS NOT NULL AND p_cierre IS NOT NULL THEN
    UPDATE public.approval_requests
       SET status = 'APPROVED', approver_id = p_quien, metadata = p_cierre
     WHERE id = p_solicitud AND status = 'PENDING';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN
      v_resultado := v_resultado || jsonb_build_object('aviso', concat_ws(' ',
        'El cobro quedó anotado, pero su solicitud ya se había resuelto.', v_resultado->>'aviso'));
    END IF;
    UPDATE public.creditos_cobros_por_aprobar SET resuelto_at = now()
     WHERE solicitud_id = p_solicitud AND resuelto_at IS NULL;
  END IF;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity, branch_id)
  VALUES (p_quien, (SELECT name FROM public.employees WHERE id = p_quien), 'CAJA_PENDIENTE_RESUELTO_A_MANO', p_id,
          coalesce(p_detalle, '{}'::jsonb) || jsonb_build_object('clase', p_clase, 'decision', p_decision,
            'motivo', btrim(p_motivo), 'resultado', v_resultado),
          'ADMIN_PANEL', 'WARNING', v_branch);

  RETURN jsonb_build_object('ok', true, 'resultado', v_resultado);
END;
$$;
-- Sólo creditos-erp, que ya comprobó el cargo y miró la caja.
REVOKE EXECUTE ON FUNCTION public.creditos_cerrar_a_mano(text, text, timestamptz, text, uuid, text, jsonb, jsonb, jsonb, jsonb, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.creditos_cerrar_a_mano(text, text, timestamptz, text, uuid, text, jsonb, jsonb, jsonb, jsonb, uuid, jsonb) TO service_role;
