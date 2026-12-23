-- Agregar y quitar un POS de tarjeta desde Mantenimiento. Va DESPUÉS de
-- mig_pos_de_tarjeta. Los de servicios no se tocan desde aquí.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.agregar_pos_de_tarjeta(p_branch_id bigint, p_terminal text, p_entidad text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_quien uuid := (SELECT public.auth_employee_id());
  v_num text := regexp_replace(coalesce(p_terminal, ''), '\s', '', 'g');
  v_ent text := upper(btrim(coalesce(p_entidad, '')));
  v_id public.caja_terminales_pos.id%TYPE;
  v_ya record;
BEGIN
  IF NOT coalesce((SELECT public.auth_has_module_permission('maintenance', 'can_edit')), false) THEN RAISE EXCEPTION 'PERMISSION_DENIED'; END IF;
  IF v_num !~ '^\d{8}$' THEN RAISE EXCEPTION 'El número del POS tiene 8 dígitos.'; END IF;
  IF v_ent !~ '^[A-Z0-9 ]{3,30}$' THEN RAISE EXCEPTION 'Elige el banco del POS.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cobro_kiosco_sucursales WHERE branch_id = p_branch_id) THEN
    RAISE EXCEPTION 'Esa sucursal no cobra desde el portal.';
  END IF;
  INSERT INTO public.caja_terminales_pos (terminal, branch_id, entidad, uso) VALUES (v_num, p_branch_id, v_ent, 'tarjeta')
  ON CONFLICT (terminal) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT t.uso, b.name INTO v_ya FROM public.caja_terminales_pos t JOIN public.branches b ON b.id = t.branch_id WHERE t.terminal = v_num;
    RAISE EXCEPTION '%', CASE WHEN v_ya.uso = 'corresponsal' THEN 'Ese es el número de los servicios en ' || v_ya.name || '. Escribe el que sale en el voucher de una venta con tarjeta.'
                              ELSE 'Ese POS ya está en ' || coalesce(v_ya.name, 'otra sucursal') || '.' END;
  END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_quien, 'POS_TARJETA_AGREGADO', p_branch_id::text, jsonb_build_object('terminal', v_num, 'entidad', v_ent), 'ADMIN_PANEL');
  RETURN jsonb_build_object('id', v_id, 'terminal', v_num, 'entidad', v_ent, 'branch_id', p_branch_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.quitar_pos_de_tarjeta(p_id bigint)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_quien uuid := (SELECT public.auth_employee_id()); v record;
BEGIN
  IF NOT coalesce((SELECT public.auth_has_module_permission('maintenance', 'can_edit')), false) THEN RAISE EXCEPTION 'PERMISSION_DENIED'; END IF;
  DELETE FROM public.caja_terminales_pos WHERE id = p_id AND uso = 'tarjeta' RETURNING * INTO v;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ese POS ya no está en la lista.'; END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_quien, 'POS_TARJETA_QUITADO', v.branch_id::text, jsonb_build_object('terminal', v.terminal, 'entidad', v.entidad), 'ADMIN_PANEL');
  RETURN jsonb_build_object('id', p_id);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.agregar_pos_de_tarjeta(bigint, text, text), public.quitar_pos_de_tarjeta(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agregar_pos_de_tarjeta(bigint, text, text), public.quitar_pos_de_tarjeta(bigint) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
