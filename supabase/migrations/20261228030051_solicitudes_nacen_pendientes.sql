SET lock_timeout = '5s';

-- Una solicitud nueva que manda una pantalla nace pendiente y sin datos de
-- decisión. Las que escribe el servidor (funciones y tareas) no pasan por aquí.
CREATE OR REPLACE FUNCTION public.solicitud_nace_pendiente()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ap uuid;
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;

  IF NEW.status IS DISTINCT FROM 'PENDING' THEN
    RAISE EXCEPTION 'Una solicitud nueva se guarda pendiente.' USING ERRCODE = '42501';
  END IF;
  NEW.current_level := 1;
  NEW.approvals     := '[]'::jsonb;
  NEW.approver_note := NULL;
  NEW.created_at    := now();
  NEW.updated_at    := now();

  -- El cambio de turno lo contesta primero la otra persona.
  IF NEW.type = 'SHIFT_CHANGE' THEN
    IF NEW.approver_id IS NULL OR NEW.approver_id = NEW.employee_id THEN
      RAISE EXCEPTION 'Elige con quién es el cambio de turno.' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  -- Las personales van a quien pueda decidirlas, que no es quien la pide.
  IF NOT public.es_solicitud_operativa(NEW.type)
     AND (NEW.approver_id IS NULL OR NEW.approver_id = NEW.employee_id
          OR NOT public.puede_aprobar_modulo(NEW.approver_id, 'requests_personales')) THEN
    SELECT e.id INTO v_ap
      FROM public.employees e
      LEFT JOIN public.roles r ON r.id = e.role_id
     WHERE e.status = 'ACTIVO' AND e.id <> NEW.employee_id
       AND public.puede_aprobar_modulo(e.id, 'requests_personales')
     ORDER BY (r.name ILIKE '%Talento Humano%') DESC NULLS LAST, (e.branch_id IS NULL), e.name
     LIMIT 1;
    IF v_ap IS NULL THEN
      RAISE EXCEPTION 'No hay quien pueda aprobar esta solicitud. Avisa a Soporte.' USING ERRCODE = 'P0001';
    END IF;
    NEW.approver_id := v_ap;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.solicitud_nace_pendiente() FROM PUBLIC, anon, authenticated;

-- «zy»: después de los que eligen a quién le toca.
CREATE OR REPLACE TRIGGER trg_zy_solicitud_nace_pendiente
  BEFORE INSERT ON public.approval_requests
  FOR EACH ROW EXECUTE FUNCTION public.solicitud_nace_pendiente();

CREATE OR REPLACE FUNCTION public.solicitud_minmax_nace_pendiente()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN NEW; END IF;
  IF NEW.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Una solicitud nueva se guarda pendiente.' USING ERRCODE = '42501';
  END IF;
  NEW.requested_at  := now();
  NEW.decided_by    := NULL;
  NEW.decided_at    := NULL;
  NEW.decision_note := NULL;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.solicitud_minmax_nace_pendiente() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_zy_minmax_nace_pendiente
  BEFORE INSERT ON public.minmax_change_requests
  FOR EACH ROW EXECUTE FUNCTION public.solicitud_minmax_nace_pendiente();
