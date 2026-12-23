SET lock_timeout = '5s';

-- La planilla no se aprueba con pendientes ni con días sin cerrar (usuario,
-- 2026-12-23). Hasta hoy sólo lo miraba la pantalla, y sólo lo que quedó escrito
-- en los renglones al generarla. Si algo no se puede leer, falla y no aprueba.

-- Lo que falta para aprobar, en frases. Vacío = se puede. Interna: la llama el
-- disparador, que corre como dueño y ve todo.
CREATE OR REPLACE FUNCTION public.planilla_falta_para_aprobar(p_planilla uuid)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  -- Los últimos días pueden quedar sin calcular: se calculan en la madrugada
  -- siguiente, y si la quincena termina en domingo se paga antes. Van como ajuste.
  c_ultimos  CONSTANT int := 3;
  v_p        public.payroll_periods%ROWTYPE;
  v_personas uuid[];
  v_hoy      date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_falta    text[] := '{}';
  v_pend     json;
  v_n        int;
  v_dias     text;
BEGIN
  SELECT * INTO v_p FROM public.payroll_periods WHERE id = p_planilla;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró la planilla.'; END IF;
  SELECT array_agg(e.employee_id) INTO v_personas FROM public.payroll_entries e WHERE e.period_id = p_planilla;
  IF v_personas IS NULL THEN RETURN ARRAY['no tiene pagos generados']; END IF;

  IF v_p.end_date - c_ultimos >= v_hoy THEN
    v_falta := v_falta || 'la quincena todavía no termina'::text;
  END IF;

  -- Lo que Talento Humano decide y no pasa por la asistencia.
  SELECT count(*) INTO v_n FROM public.payroll_entries e
   WHERE e.period_id = p_planilla AND (coalesce(e.incapacidad_pendiente_dias, 0) > 0 OR coalesce(e.suspension_pendiente_dias, 0) > 0);
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' persona con incapacidad o suspensión sin decidir' ELSE ' personas con incapacidad o suspensión sin decidir' END);
  END IF;

  -- La misma cuenta que frena el cierre de la quincena.
  v_pend := public.pendientes_de_quincena(v_p.start_date, v_p.end_date, v_personas);
  v_n := (v_pend->>'total')::int;
  IF v_n IS NULL THEN RAISE EXCEPTION 'No se pudo leer lo pendiente de la quincena. Intenta de nuevo.'; END IF;
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' pendiente en Auditoría de tiempos' ELSE ' pendientes en Auditoría de tiempos' END);
  END IF;

  SELECT count(*) INTO v_n FROM public.timesheets t
   WHERE t.work_date BETWEEN v_p.start_date AND v_p.end_date AND t.employee_id = ANY (v_personas) AND t.status IS DISTINCT FROM 'APPROVED';
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' día de asistencia sin aprobar' ELSE ' días de asistencia sin aprobar' END);
  END IF;

  -- Un día que nadie tiene calculado: el cálculo de esa madrugada no corrió.
  SELECT count(*), string_agg(to_char(d.dia, 'DD/MM'), ', ' ORDER BY d.dia) INTO v_n, v_dias
    FROM (SELECT g::date AS dia FROM generate_series(v_p.start_date, v_p.end_date, interval '1 day') g) d
   WHERE d.dia < v_hoy
     AND NOT (d.dia > v_p.end_date - c_ultimos AND d.dia >= v_hoy - 1)   -- el de ayer, si es de los últimos
     AND NOT EXISTS (SELECT 1 FROM public.timesheets t WHERE t.work_date = d.dia AND t.employee_id = ANY (v_personas));
  IF v_n > 0 THEN
    v_falta := v_falta || (CASE WHEN v_n = 1 THEN 'un día sin calcular (' ELSE v_n || ' días sin calcular (' END || v_dias || ')');
  END IF;

  -- Las horas o una decisión cambiaron después de generar: los montos son viejos.
  SELECT count(DISTINCT e.employee_id) INTO v_n FROM public.payroll_entries e
   WHERE e.period_id = p_planilla
     AND (EXISTS (SELECT 1 FROM public.timesheets t WHERE t.employee_id = e.employee_id
                     AND t.work_date BETWEEN v_p.start_date AND v_p.end_date
                     AND greatest(t.updated_at, t.created_at) > greatest(e.updated_at, e.created_at))
       OR EXISTS (SELECT 1 FROM public.descanso_semanal_decisiones x WHERE x.employee_id = e.employee_id
                     AND x.semana + 6 BETWEEN v_p.start_date AND v_p.end_date
                     AND greatest(x.updated_at, x.created_at) > greatest(e.updated_at, e.created_at)));
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' persona con horas que cambiaron después de generar la planilla' ELSE ' personas con horas que cambiaron después de generar la planilla' END);
  END IF;
  RETURN v_falta;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.planilla_falta_para_aprobar(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.planilla_falta_para_aprobar(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.planilla_freno_de_estado()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_antes text := CASE WHEN TG_OP = 'INSERT' THEN 'DRAFT' ELSE coalesce(OLD.status, 'DRAFT') END;
  v_falta text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF v_antes <> 'DRAFT' THEN
      RAISE EXCEPTION 'Una planilla aprobada o pagada no se borra.' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' AND coalesce(NEW.status, 'DRAFT') <> 'DRAFT' THEN
    RAISE EXCEPTION 'Una planilla nueva empieza en borrador.' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND v_antes <> 'DRAFT'
     AND (NEW.start_date, NEW.end_date, NEW.branch_id) IS DISTINCT FROM (OLD.start_date, OLD.end_date, OLD.branch_id) THEN
    RAISE EXCEPTION 'Una planilla aprobada no cambia de fechas ni de sucursal.' USING ERRCODE = 'P0001';
  END IF;
  IF coalesce(NEW.status, 'DRAFT') = v_antes THEN RETURN NEW; END IF;

  IF v_antes = 'DRAFT' AND NEW.status = 'APPROVED' THEN
    -- El RLS sólo pide poder editar; aprobar es otro permiso.
    IF (SELECT auth.role()) = 'authenticated' AND NOT coalesce((SELECT public.auth_has_module_permission('payroll', 'can_approve')), false) THEN
      RAISE EXCEPTION 'No tienes permiso para aprobar la planilla.' USING ERRCODE = '42501';
    END IF;
    -- Ningún día cambia mientras se aprueba: lo que se revisa es lo que se guarda.
    PERFORM pg_advisory_xact_lock(hashtext('planilla-aprobar'));
    v_falta := public.planilla_falta_para_aprobar(NEW.id);
    IF cardinality(v_falta) > 0 THEN
      -- El aviso de la pantalla descarta lo que pasa de 240 letras: dos motivos y cuántos más.
      RAISE EXCEPTION 'No se puede aprobar la planilla: %. Resuélvelo y vuelve a generarla.',
        array_to_string(v_falta[1:2], ', ') || CASE WHEN cardinality(v_falta) > 2 THEN ' y ' || (cardinality(v_falta) - 2) || ' más' ELSE '' END
        USING ERRCODE = 'P0001';
    END IF;
  ELSIF NOT (v_antes = 'APPROVED' AND NEW.status = 'PAID') THEN
    RAISE EXCEPTION '%', CASE WHEN NEW.status = 'PAID' THEN 'Primero hay que aprobar la planilla.'
                              ELSE 'Una planilla aprobada no vuelve a borrador.' END
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.planilla_freno_de_estado() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS planilla_freno_de_estado ON public.payroll_periods;
CREATE TRIGGER planilla_freno_de_estado BEFORE INSERT OR UPDATE OR DELETE ON public.payroll_periods
  FOR EACH ROW EXECUTE FUNCTION public.planilla_freno_de_estado();
