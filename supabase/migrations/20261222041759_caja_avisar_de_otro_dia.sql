-- «Ese dinero no se movió hoy» (2026-12-21): la caja rechazó un movimiento por
-- ser de otro día y la persona contestó que el dinero se movió AQUEL día. El
-- portal no lo puede meter en la caja de hoy; lo tiene que saber el jefe de
-- sucursal. Lo llama la pantalla con la sesión de la persona.
--
-- Devuelve true sólo si el aviso salió (o ya había salido por la misma clave).
-- Un aviso por clave: insistir no vuelve a avisar.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.caja_avisar_de_otro_dia(
  p_branch_id bigint, p_dia date, p_sentido text, p_monto numeric, p_concepto text, p_clave text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_concepto text := left(btrim(coalesce(p_concepto, '')), 120);
  v_clave text := nullif(left(btrim(coalesce(p_clave, '')), 100), '');
  v_target text;
  v_a uuid[];
  v_quien text;
  v_n integer;
BEGIN
  IF v_yo IS NULL
     OR NOT (SELECT public.auth_has_module_permission('caja_vales', 'can_edit'))
     OR NOT ((SELECT public.auth_module_scope('caja_vales')) = 'ALL'
             OR p_branch_id = (SELECT public.auth_employee_branch_id())) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED' USING ERRCODE = '42501';
  END IF;
  IF p_dia IS NULL OR p_sentido IS NULL OR p_sentido NOT IN ('ENTRADA', 'SALIDA') OR coalesce(p_monto, 0) <= 0 THEN
    RAISE EXCEPTION 'DATOS_INVALIDOS';
  END IF;

  v_target := coalesce(v_clave, 'sin-clave:' || md5(concat_ws('|', v_yo, p_branch_id, p_dia, p_sentido, p_monto, v_concepto)));
  -- Dos toques a la vez son un solo aviso.
  PERFORM pg_advisory_xact_lock(hashtextextended('caja-otro-dia:' || v_target, 0));
  IF EXISTS (SELECT 1 FROM public.audit_logs WHERE action = 'CAJA_OTRO_DIA_AVISADO' AND target_id = v_target) THEN
    RETURN true;
  END IF;

  -- El jefe de la sucursal. Si no hay, o es quien llama, los que revisan cortes.
  SELECT array_agg(e.id) INTO v_a FROM public.employees e
   WHERE e.status = 'ACTIVO' AND e.id <> v_yo AND public.es_jefe_de_sala(e.id, p_branch_id);
  IF v_a IS NULL THEN v_a := array_remove(public.destinatarios_de_cortes(p_branch_id::integer), v_yo); END IF;
  IF coalesce(cardinality(v_a), 0) = 0 THEN RETURN false; END IF;

  SELECT name INTO v_quien FROM public.employees WHERE id = v_yo;
  v_n := public.notify_employees(
    p_recipients => v_a, p_type => 'CAJA_PENDIENTE',
    p_title => CASE WHEN p_sentido = 'ENTRADA' THEN 'Un ingreso' ELSE 'Una salida' END || ' del ' || to_char(p_dia, 'DD/MM') || ' no quedó en la caja',
    p_body => coalesce(v_quien, 'Alguien') || ' anotó $' || to_char(p_monto, 'FM999999990.00')
              || CASE WHEN v_concepto <> '' THEN ' (' || v_concepto || ')' ELSE '' END
              || ' y el dinero se movió ese día. Esa caja ya cerró: revisa el corte del ' || to_char(p_dia, 'DD/MM') || '.',
    p_link => '/cortes',
    p_metadata => jsonb_build_object('origen', 'caja-otro-dia', 'dia', p_dia, 'sentido', p_sentido, 'monto', p_monto, 'clave', v_clave),
    p_push => true, p_branch_id => p_branch_id::integer);
  IF coalesce(v_n, 0) = 0 THEN RETURN false; END IF;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity, branch_id)
  VALUES (v_yo, v_quien, 'CAJA_OTRO_DIA_AVISADO', v_target,
          jsonb_build_object('dia', p_dia, 'sentido', p_sentido, 'monto', p_monto, 'concepto', v_concepto, 'avisados', v_n),
          'ADMIN_PANEL', 'WARNING', p_branch_id);
  RETURN true;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.caja_avisar_de_otro_dia(bigint, date, text, numeric, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_avisar_de_otro_dia(bigint, date, text, numeric, text, text) TO authenticated, service_role;
