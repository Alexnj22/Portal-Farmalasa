-- Quien está de apoyo en otra sucursal puede usar Preventa ahí mientras dure.
SET lock_timeout = '5s';

DO $g$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.preventa_puede(uuid, bigint, text)'::regprocedure) <> 'a65e376ef73eabc32e3a794c45412506' THEN
    RAISE EXCEPTION 'preventa_puede cambió: parte de la definición viva.';
  END IF;
END $g$;

CREATE OR REPLACE FUNCTION public.preventa_puede(p_employee uuid, p_branch bigint, p_que text DEFAULT 'can_edit'::text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE e public.employees; v_puede boolean; v_todas boolean;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee AND status = 'ACTIVO';
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT bool_or(CASE p_que WHEN 'can_view' THEN rp.can_view OR rp.can_edit
                            WHEN 'can_approve' THEN rp.can_approve ELSE rp.can_edit END),
         bool_or(rp.scope = 'ALL')
    INTO v_puede, v_todas
    FROM public.role_permissions rp
   WHERE rp.role_id IN (e.role_id, e.secondary_role_id) AND rp.module_key = 'preventa';
  IF NOT coalesce(v_puede, false) THEN RETURN false; END IF;
  IF p_que = 'can_approve' OR coalesce(v_todas, false) OR e.branch_id = p_branch THEN RETURN true; END IF;
  -- La sucursal donde está de apoyo hoy; al terminar el apoyo deja de valer sola.
  IF p_branch = public.sala_de_apoyo_vigente(e.id) THEN RETURN true; END IF;
  RETURN e.branch_id IS NOT NULL AND p_branch = ANY (coalesce(public.salas_que_cubre_ahora(e.branch_id::int), '{}'));
END $function$;
