SET lock_timeout = '5s';

-- Va DESPUÉS de marcas-borradas y de planilla-enero/2_novedad_cubre_el_dia.
DO $h$
BEGIN
  IF position('asistencia_marcas_borradas' in pg_get_functiondef('public.asistencia_dias_por_reconsolidar()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Falta marcas-borradas: aplicar ésa antes';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ausencias_justificadas_en'
                   AND (md5(pg_get_functiondef(p.oid)) = 'ae53ef1ed8b87070b6aed415a31e5b8b' OR p.prosrc ~ 'Suspensión revocada')) THEN
    RAISE EXCEPTION 'ausencias_justificadas_en cambió desde que se leyó: rehacer este archivo';
  END IF;
END $h$;

-- El día en que alguien con turno no marcó porque no había equipo para marcar.
-- Talento Humano decide si trabajó o faltó; la decisión vive en su fila y un
-- recálculo no la borra (mismo modelo que `extra_decision`).
ALTER TABLE public.timesheets
  ADD COLUMN IF NOT EXISTS sin_marcador     boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dia_decision     text,
  ADD COLUMN IF NOT EXISTS dia_decidida_por uuid,
  ADD COLUMN IF NOT EXISTS dia_decidida_el  timestamptz;
ALTER TABLE public.timesheets DROP CONSTRAINT IF EXISTS timesheets_dia_decision_check;
ALTER TABLE public.timesheets ADD CONSTRAINT timesheets_dia_decision_check CHECK (dia_decision IS NULL OR dia_decision IN ('TRABAJO', 'FALTO'));
COMMENT ON COLUMN public.timesheets.sin_marcador IS 'Tenía turno, no marcó y su sucursal no tenía equipo activo al empezar. Lo escribe consolidate-timesheets.';
COMMENT ON COLUMN public.timesheets.dia_decision IS 'TRABAJO o FALTO, sólo por decidir_dias_sin_marca.';

-- La policy de UPDATE deja editar la fila a quien tiene time_audit: sin este
-- freno podría firmar la decisión con el nombre de otra persona.
CREATE OR REPLACE FUNCTION public.timesheets_decision_solo_por_funcion()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, extensions AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'La decisión de un día sin marca se guarda sólo desde «Por decidir».' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.timesheets_decision_solo_por_funcion() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_timesheets_decision_solo_por_funcion ON public.timesheets;
CREATE TRIGGER trg_timesheets_decision_solo_por_funcion BEFORE UPDATE ON public.timesheets
  FOR EACH ROW WHEN (NEW.dia_decision IS DISTINCT FROM OLD.dia_decision OR NEW.dia_decidida_por IS DISTINCT FROM OLD.dia_decidida_por
                  OR NEW.dia_decidida_el IS DISTINCT FROM OLD.dia_decidida_el OR NEW.sin_marcador IS DISTINCT FROM OLD.sin_marcador)
  EXECUTE FUNCTION public.timesheets_decision_solo_por_funcion();

CREATE OR REPLACE FUNCTION public.decidir_dias_sin_marca(p_ids uuid[], p_decision text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_quien uuid := public.auth_employee_id();
  v_n     integer;
BEGIN
  IF p_decision IS NOT NULL AND p_decision NOT IN ('TRABAJO', 'FALTO') THEN
    RAISE EXCEPTION 'Decisión no válida: %', p_decision;
  END IF;
  IF v_quien IS NULL THEN RAISE EXCEPTION 'No se pudo saber quién decide.'; END IF;
  IF coalesce(cardinality(p_ids), 0) = 0 THEN RETURN 0; END IF;
  IF NOT public.asistencia_puede_corregir((SELECT array_agg(DISTINCT t.employee_id) FROM public.timesheets t WHERE t.id = ANY (p_ids))) THEN
    RAISE EXCEPTION 'No tienes permiso para decidir estos días.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.timesheets t WHERE t.id = ANY (p_ids) AND t.employee_id = v_quien) THEN
    RAISE EXCEPTION 'No puedes decidir tus propios días. Pídelo a otra persona.' USING ERRCODE = '42501';
  END IF;
  WITH u AS (
    UPDATE public.timesheets t
       SET dia_decision     = p_decision,
           dia_decidida_por = CASE WHEN p_decision IS NULL THEN NULL ELSE v_quien END,
           -- Al deshacer también se anota la hora: la madrugada lo recalcula.
           dia_decidida_el  = now(),
           updated_at       = now()
     WHERE t.id = ANY (p_ids) AND t.sin_marcador AND t.status <> 'APPROVED'
       AND t.dia_decision IS DISTINCT FROM p_decision
     RETURNING t.id, t.employee_id, t.work_date
  ), b AS (
    INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity)
    SELECT v_quien, (SELECT e.name FROM public.employees e WHERE e.id = v_quien), 'DECIDIR_DIA_SIN_MARCA', u.id::text,
           jsonb_build_object('employee_id', u.employee_id, 'fecha', u.work_date, 'decision', p_decision), 'ADMIN_PANEL', 'INFO'
      FROM u
    RETURNING 1
  )
  SELECT count(*) INTO v_n FROM u;
  IF v_n = 0 THEN
    RAISE EXCEPTION 'No se guardó ninguna decisión: esos días ya están aprobados, ya tenían esa decisión o sí se podía marcar.';
  END IF;
  RETURN v_n;
END $$;

-- La misma regla que las policies de `attendance`: editar Auditoría de tiempos,
-- y si su alcance no es toda la red, sólo la gente de su sucursal.
CREATE OR REPLACE FUNCTION public.asistencia_puede_corregir(p_empleados uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT coalesce(cardinality(p_empleados), 0) > 0
     AND public.auth_no_bloqueado()
     AND public.auth_has_module_permission('time_audit', 'can_edit')
     AND (public.auth_module_scope('time_audit') = 'ALL'
       OR NOT EXISTS (SELECT 1 FROM unnest(p_empleados) p(id)
                       WHERE NOT EXISTS (SELECT 1 FROM public.employees e
                                          WHERE e.id = p.id AND e.branch_id = public.auth_employee_branch_id())))
$$;

REVOKE EXECUTE ON FUNCTION public.asistencia_puede_corregir(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.asistencia_puede_corregir(uuid[]) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.decidir_dias_sin_marca(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decidir_dias_sin_marca(uuid[], text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.asistencia_dias_por_reconsolidar()
 RETURNS SETOF date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH m AS (
    SELECT a.timestamp t, a.details->'correccion'->>'antes' antes,
           -- La última vez que alguien la tocó. `details` lo puede escribir la
           -- persona: una fecha mal escrita no puede tumbar el cálculo de todos.
           greatest(
             CASE WHEN coalesce(a.details->>'recuperadoDeCola', '') NOT IN ('', 'false', '0')
                    OR coalesce(a.details->>'manualAudit', '') NOT IN ('', 'false', '0') THEN a.created_at END,
             CASE WHEN pg_input_is_valid(a.details->'correccion'->>'confirmado_at', 'timestamptz') THEN (a.details->'correccion'->>'confirmado_at')::timestamptz END,
             CASE WHEN pg_input_is_valid(a.details->>'confirmedAt', 'timestamptz') THEN (a.details->>'confirmedAt')::timestamptz END) tocada
      FROM public.attendance a
     WHERE a.timestamp > now() - interval '60 days' AND a.details IS NOT NULL
  ), h AS (
    SELECT m.tocada, (x.t AT TIME ZONE 'America/El_Salvador') l
      FROM m CROSS JOIN LATERAL (SELECT m.t UNION ALL SELECT m.antes::timestamptz WHERE pg_input_is_valid(m.antes, 'timestamptz')) x(t)
     WHERE m.tocada BETWEEN now() - interval '26 hours' AND now() + interval '5 minutes'
    UNION ALL
    -- La marca borrada ya no está en la tabla: queda en su registro.
    SELECT b.created_at, (b.marca_at AT TIME ZONE 'America/El_Salvador')
      FROM public.asistencia_marcas_borradas b
     WHERE b.created_at > now() - interval '26 hours' AND b.marca_at > now() - interval '60 days'
    UNION ALL
    -- «Trabajó» o «Faltó»: normalmente se aplica al momento; esto es el respaldo.
    -- A mediodía, para que cuente sólo ese día y no el anterior.
    SELECT t.dia_decidida_el, t.work_date::timestamp + time '12:00'
      FROM public.timesheets t
     WHERE t.dia_decidida_el > now() - interval '26 hours' AND t.work_date > (now() - interval '60 days')::date
    UNION ALL
    -- Una vacación, incapacidad, permiso o suspensión registrada, aprobada o
    -- anulada después: sus días ya pasados se calculan otra vez.
    SELECT n.tocada, g::date::timestamp + time '12:00'
      FROM (
        SELECT greatest(e.created_at,
                 CASE WHEN pg_input_is_valid(e.metadata->>'cancelledAt', 'timestamptz') THEN (e.metadata->>'cancelledAt')::timestamptz END,
                 CASE WHEN pg_input_is_valid(e.metadata->>'editedAt', 'timestamptz') THEN (e.metadata->>'editedAt')::timestamptz END) tocada,
               e.date::text desde, e.metadata->>'endDate' hasta, e.metadata->'permissionDates' sueltos
          FROM public.employee_events e
         WHERE e.type IN ('VACATION', 'DISABILITY', 'PERMIT', 'SUSPENSION', 'VACATION_RECALL')
        UNION ALL
        SELECT r.updated_at, coalesce(nullif(r.metadata->>'startDate', ''), r.metadata->>'date'), r.metadata->>'endDate', r.metadata->'permissionDates'
          FROM public.approval_requests r
         WHERE r.type IN ('VACATION', 'DISABILITY', 'PERMIT') AND r.status IN ('APPROVED', 'CANCELLED')
        UNION ALL
        SELECT v.updated_at, v.start_date::text, v.end_date::text, NULL FROM public.vacation_plans v WHERE v.status <> 'PLANNED'
      ) n
      CROSS JOIN LATERAL (
        SELECT generate_series(greatest(n.desde::date, (now() - interval '60 days')::date)::timestamp,
                               least(coalesce(CASE WHEN pg_input_is_valid(nullif(n.hasta, ''), 'date') THEN n.hasta::date END, n.desde::date), (now() AT TIME ZONE 'America/El_Salvador')::date)::timestamp,
                               interval '1 day') g
         WHERE pg_input_is_valid(n.desde, 'date')
        UNION
        SELECT x::date::timestamp FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(n.sueltos) = 'array' THEN n.sueltos ELSE '[]'::jsonb END) x
         WHERE pg_input_is_valid(x, 'date') AND x::date BETWEEN (now() - interval '60 days')::date AND (now() AT TIME ZONE 'America/El_Salvador')::date
      ) z
     WHERE n.tocada > now() - interval '26 hours'
  )
  SELECT DISTINCT d
    FROM h CROSS JOIN LATERAL (
      SELECT h.l::date d
      -- Antes de las 8:00 a. m. puede ser la salida del turno de la noche anterior.
      UNION ALL SELECT h.l::date - 1 WHERE h.l::time < '08:00') z
   WHERE h.tocada >= ((z.d + 1)::timestamp + time '02:00') AT TIME ZONE 'America/El_Salvador'
   ORDER BY d;
$function$;

CREATE OR REPLACE FUNCTION public.ausencias_justificadas_en(p_fecha date)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  RETURN (
    WITH t AS (
      SELECT ev.employee_id, ev.type AS tipo, NULL::timestamptz AS desde_cuando FROM public.employee_events ev
       WHERE ev.type IN ('VACATION', 'DISABILITY', 'PERMIT')
         AND public.novedad_cubre_el_dia(ev.type, ev.date, ev.metadata, p_fecha)
      UNION ALL
      SELECT ar.employee_id, ar.type, ar.created_at FROM public.approval_requests ar
       WHERE ar.type IN ('VACATION', 'DISABILITY', 'PERMIT') AND ar.status = 'APPROVED'
         AND public.novedad_cubre_el_dia(ar.type,
               CASE WHEN left(coalesce(nullif(ar.metadata->>'startDate', ''), nullif(ar.metadata->>'date', ''), ar.metadata->'permissionDates'->>0), 10) ~ '^\d{4}-\d{2}-\d{2}$'
                    THEN left(coalesce(nullif(ar.metadata->>'startDate', ''), nullif(ar.metadata->>'date', ''), ar.metadata->'permissionDates'->>0), 10)::date END,
               ar.metadata, p_fecha)
      UNION ALL
      SELECT vp.employee_id, 'VACATION', coalesce(vp.updated_at, vp.created_at) FROM public.vacation_plans vp
       WHERE vp.status IN ('CONFIRMED', 'TAKEN') AND p_fecha BETWEEN vp.start_date AND vp.end_date
      UNION ALL
      -- Suspensión revocada: hasta el día en que se revocó, la persona no podía
      -- marcar. Esos días no son una falta suya. Si marcó, vale su marca.
      SELECT ev.employee_id, 'SUSPENSION', NULL FROM public.employee_events ev
       WHERE ev.type = 'SUSPENSION' AND ev.metadata->'reclamo'->>'estado' = 'REVOCADA'
         AND public.novedad_cubre_el_dia(ev.type, ev.date, ev.metadata - 'reclamo', p_fecha)
         AND (NOT pg_input_is_valid(coalesce(ev.metadata->'reclamo'->>'fecha', ''), 'date')
              OR p_fecha <= (ev.metadata->'reclamo'->>'fecha')::date)
    ), u AS (
      SELECT DISTINCT ON (t.employee_id) t.employee_id, t.tipo FROM t
       WHERE t.employee_id IS NOT NULL
         -- Anulada o corregida en el historial: tampoco vale por la solicitud o
         -- el plan de antes. Uno posterior a la anulación sí vale.
         AND NOT (t.desde_cuando IS NOT NULL AND EXISTS (SELECT 1 FROM public.employee_events a
                   WHERE a.employee_id = t.employee_id AND a.type = t.tipo
                     AND a.metadata->>'status' IN ('CANCELLED', 'SUPERSEDED')
                     AND public.novedad_cubre_el_dia(a.type, a.date, a.metadata - 'status' - 'applyStatus', p_fecha)
                     AND t.desde_cuando <= CASE WHEN pg_input_is_valid(coalesce(a.metadata->>'cancelledAt', a.metadata->>'editedAt'), 'timestamptz')
                                                THEN coalesce(a.metadata->>'cancelledAt', a.metadata->>'editedAt')::timestamptz ELSE now() END))
         AND NOT (t.tipo = 'VACATION' AND EXISTS (SELECT 1 FROM public.employee_events r
                   WHERE r.employee_id = t.employee_id AND r.type = 'VACATION_RECALL' AND r.date = p_fecha))
       ORDER BY t.employee_id, array_position(ARRAY['DISABILITY', 'VACATION', 'PERMIT', 'SUSPENSION'], t.tipo)
    )
    SELECT coalesce(json_agg(to_json(u)), '[]'::json) FROM u);
END $function$;

NOTIFY pgrst, 'reload schema';
