SET lock_timeout = '5s';
-- `solicitud_se_aplica_sola`: además, la factura tiene que ser de la sucursal
-- de quien la pide (la de su ficha). Una de otra sucursal sigue con
-- autorización: la sucursal que viaja en la solicitud la pone el navegador y
-- no prueba nada.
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
  SELECT id, tipo_documento, estado, fecha, branch_id INTO f FROM public.sales_invoices
   WHERE id = nullif(p_metadata->>'invoice_id', '')::bigint;
  IF NOT FOUND THEN RETURN json_build_object('sola', false, 'motivo', 'sin_factura'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = v_emp AND e.branch_id = f.branch_id) THEN
    RETURN json_build_object('sola', false, 'motivo', 'otra_sucursal');
  END IF;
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
