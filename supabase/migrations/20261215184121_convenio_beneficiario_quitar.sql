SET lock_timeout = '5s';

-- Quitar a un beneficiario de un convenio (pedido del usuario, 2026-12-15:
-- «¿cómo elimino o deselecciono a uno?»). Borrado lógico: `activo = false`,
-- nunca DELETE, porque las ventas pasadas lo siguen nombrando. Volver a
-- agregarlo con el mismo nombre lo reactiva (convenio_beneficiario_agregar ya
-- busca por nombre sin tildes). La lista deja de devolver a los inactivos.

CREATE OR REPLACE FUNCTION public.convenio_beneficiario_quitar(p_branch bigint, p_beneficiario bigint)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_emp uuid := public.auth_employee_id(); b public.convenio_beneficiarios;
BEGIN
  IF NOT public.preventa_puede(v_emp, p_branch) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO b FROM public.convenio_beneficiarios WHERE id = p_beneficiario FOR UPDATE;
  IF b.id IS NULL THEN RAISE EXCEPTION 'Esa persona ya no está en la lista.'; END IF;
  IF NOT b.activo THEN RETURN json_build_object('ok', true, 'id', b.id, 'sin_cambio', true); END IF;
  UPDATE public.convenio_beneficiarios SET activo = false WHERE id = b.id;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'CONVENIO_BENEFICIARIO_QUITADO', b.id::text,
          jsonb_build_object('convenio_customer_id', b.convenio_customer_id, 'titular_customer_id', b.titular_customer_id,
                             'nombre', b.nombre, 'branch_id', p_branch), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'id', b.id);
END $$;

REVOKE EXECUTE ON FUNCTION public.convenio_beneficiario_quitar(bigint, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.convenio_beneficiario_quitar(bigint, bigint) TO authenticated, service_role;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.convenio_beneficiarios_de(bigint,bigint,bigint)'::regprocedure);
  a constant text := $q$WHERE b.convenio_customer_id = p_convenio AND b.titular_customer_id = p_titular);$q$;
BEGIN
  IF v_def LIKE '%AND b.activo)%' THEN RAISE NOTICE 'convenio_beneficiarios_de: ya aplicada'; RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'convenio_beneficiarios_de: el trozo no aparece exactamente 1 vez';
  END IF;
  EXECUTE replace(v_def, a, $q$WHERE b.convenio_customer_id = p_convenio AND b.titular_customer_id = p_titular AND b.activo);$q$);
END $$;
