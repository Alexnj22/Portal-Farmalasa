SET lock_timeout = '5s';

-- Un ingreso en vacaciones por persona y día, lo intente quien lo intente.
CREATE UNIQUE INDEX IF NOT EXISTS employee_events_un_ingreso_por_dia
  ON public.employee_events (employee_id, date)
  WHERE type = 'VACATION_RECALL' AND coalesce(metadata->>'status', '') <> 'CANCELLED';

-- Autorizar el ingreso de alguien que está de vacaciones: el turno de ese día y
-- el evento, los dos o ninguno. Las horas quedan sólo como previstas: las
-- debidas salen de lo que marque (`contar_ingreso_en_vacaciones`). INVOKER: quién puede lo
-- siguen decidiendo las reglas de cada tabla. `p_dia` es el día como lo guarda el
-- horario (turno del catálogo u horas propias, con su almuerzo).
CREATE OR REPLACE FUNCTION public.autorizar_ingreso_en_vacaciones(
  p_employee_id uuid, p_fecha date, p_dia jsonb, p_motivo text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_hoy    date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_motivo text := nullif(btrim(p_motivo), '');
  v_ini    date;
  v_fin    date;
  v_turno  jsonb;
  v_res    jsonb;
  v_dia    jsonb;
  v_antes  jsonb;
  v_lunes  date := p_fecha - (extract(isodow FROM p_fecha)::int - 1);
  v_dow    text := extract(dow FROM p_fecha)::int::text;
  v_horas  numeric;
  v_evento uuid;
BEGIN
  IF p_employee_id IS NULL OR p_fecha IS NULL OR p_dia IS NULL OR v_motivo IS NULL THEN
    RAISE EXCEPTION 'Fecha, horas y motivo son obligatorios.' USING ERRCODE = 'P0001';
  END IF;

  SELECT e.date, nullif(e.metadata->>'endDate', '')::date INTO v_ini, v_fin
    FROM public.employee_events e
   WHERE e.employee_id = p_employee_id AND e.type = 'VACATION' AND e.date <= v_hoy
     AND coalesce(nullif(e.metadata->>'endDate', '')::date, v_hoy) >= v_hoy
     AND coalesce(e.metadata->>'status', '') <> 'CANCELLED'
   ORDER BY e.date DESC LIMIT 1;
  IF v_ini IS NULL THEN
    RAISE EXCEPTION 'Esta persona no está de vacaciones hoy.' USING ERRCODE = 'P0001';
  END IF;
  IF p_fecha < v_ini OR p_fecha > coalesce(v_fin, p_fecha) THEN
    RAISE EXCEPTION 'La fecha debe estar dentro de sus vacaciones.' USING ERRCODE = 'P0001';
  END IF;

  IF coalesce(p_dia->>'shiftId', '') ~ '^[0-9]+$' THEN
    SELECT to_jsonb(t) INTO v_turno FROM public.shifts t
     WHERE t.id = (p_dia->>'shiftId')::bigint AND t.is_active IS NOT FALSE;
    IF v_turno IS NULL THEN
      RAISE EXCEPTION 'Ese turno ya no se puede asignar. Elige otro.' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  -- La cuenta del día es la de siempre: sin el almuerzo.
  v_res := public.turno_del_dia(p_dia, v_turno);
  v_horas := round(coalesce((v_res->>'minutos_pagados')::numeric, 0) / 60, 1);
  IF NOT coalesce((v_res->>'trabaja')::boolean, false) OR v_horas <= 0 THEN
    RAISE EXCEPTION 'Elige a qué hora entra y a qué hora sale.' USING ERRCODE = 'P0001';
  END IF;
  v_dia := p_dia || jsonb_build_object('isOff', false, 'note', 'Ingreso en vacaciones');

  -- Cómo estaba ese día: es lo que se devuelve si el ingreso se cancela.
  SELECT er.schedule_data -> v_dow INTO v_antes FROM public.employee_rosters er
   WHERE er.employee_id = p_employee_id AND er.week_start_date = v_lunes;

  BEGIN
    INSERT INTO public.employee_events (employee_id, type, date, note, metadata)
    VALUES (p_employee_id, 'VACATION_RECALL', p_fecha, v_motivo, jsonb_build_object(
      'dia', v_dia, 'dia_antes', v_antes, 'horas_previstas', v_horas, 'conteo', 'PREVISTO',
      'approved_by', (SELECT public.auth_employee_id()), 'reason', v_motivo))
    RETURNING id INTO v_evento;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'El ingreso de ese día ya está autorizado.' USING ERRCODE = 'P0001';
  WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'No tienes permiso para autorizar el ingreso de esta persona.' USING ERRCODE = '42501';
  END;

  PERFORM public.guardar_dia_de_horario(p_employee_id, v_lunes, v_dow, v_dia);

  RETURN jsonb_build_object('evento', v_evento, 'previstas', v_horas,
    -- Sin publicar, la persona no ve ese día ni le llega el aviso de entrada.
    'publicada', EXISTS (SELECT 1 FROM public.employee_rosters er WHERE er.employee_id = p_employee_id
                          AND er.week_start_date = v_lunes AND er.status = 'PUBLISHED'));
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.autorizar_ingreso_en_vacaciones(uuid, date, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.autorizar_ingreso_en_vacaciones(uuid, date, jsonb, text) TO authenticated, service_role;

-- Las horas debidas por un ingreso: las que quedaron en su día de asistencia, con
-- tope en las previstas. Lo que se quede de más no se suma: si hizo falta, se
-- autoriza como hora extra. Sin salida marcada queda por revisar y no suma nada
-- hasta que Talento Humano lo resuelve. Se vuelve a contar cada vez que ese día
-- cambia: suma o resta sólo la diferencia.
CREATE OR REPLACE FUNCTION public.contar_ingreso_en_vacaciones(p_employee_id uuid, p_fecha date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ev     public.employee_events;
  v_dia    public.timesheets;
  v_conteo text;
  v_horas  numeric := 0;
  v_antes  numeric;
  v_dest   uuid[];
BEGIN
  -- Sin `horas_previstas` lo guardó una pantalla anterior, que ya sumó sus
  -- horas: no se vuelve a contar.
  IF NOT EXISTS (SELECT 1 FROM public.employee_events
                  WHERE employee_id = p_employee_id AND type = 'VACATION_RECALL' AND date = p_fecha
                    AND metadata->>'horas_previstas' IS NOT NULL
                    AND coalesce(metadata->>'status', '') <> 'CANCELLED') THEN RETURN; END IF;
  -- Primero la persona y después el evento, el mismo orden que al cancelar.
  PERFORM 1 FROM public.employees WHERE id = p_employee_id FOR NO KEY UPDATE;
  SELECT * INTO v_ev FROM public.employee_events
   WHERE employee_id = p_employee_id AND type = 'VACATION_RECALL' AND date = p_fecha
     AND metadata->>'horas_previstas' IS NOT NULL
     AND coalesce(metadata->>'status', '') <> 'CANCELLED' FOR NO KEY UPDATE;
  IF v_ev.id IS NULL THEN RETURN; END IF;
  SELECT * INTO v_dia FROM public.timesheets WHERE employee_id = p_employee_id AND work_date = p_fecha;

  IF v_dia.id IS NULL THEN
    -- El día todavía no se calcula, o se quitó: no hay nada que contar.
    v_conteo := 'PREVISTO';
  ELSIF v_dia.is_absent THEN
    v_conteo := 'NO_VINO';
  -- La salida que se puso sola vale cuando Talento Humano la da por revisada.
  ELSIF v_dia.status = 'INCOMPLETE' OR (v_dia.status = 'AUTO_PUNCHED' AND (v_dia.actual_end_time IS NULL OR EXISTS (
          SELECT 1 FROM public.attendance a
           WHERE a.employee_id = p_employee_id AND a.timestamp BETWEEN coalesce(v_dia.actual_start_time, v_dia.actual_end_time) AND v_dia.actual_end_time
             AND coalesce(a.details->>'autoInserted', '') NOT IN ('', 'false', '0')
             AND coalesce(a.details->>'pendingHRReview', '') NOT IN ('', 'false', '0')))) THEN
    v_conteo := 'POR_REVISAR';
  ELSE
    v_conteo := 'CONTADO';
    v_horas := round(least(coalesce(v_dia.regular_hours, 0) + coalesce(v_dia.overtime_hours, 0),
                           coalesce((v_ev.metadata->>'horas_previstas')::numeric, 0)), 2);
  END IF;
  v_antes := coalesce((v_ev.metadata->>'hours_worked')::numeric, 0);
  IF v_conteo IS NOT DISTINCT FROM v_ev.metadata->>'conteo' AND v_horas = v_antes THEN RETURN; END IF;

  -- Al construir el pago o el descanso de estas horas: el tope en 0 pierde la
  -- diferencia si el día baja después de usarlas. Llevar ahí la cuenta de lo usado.
  UPDATE public.employees SET hours_owed = greatest(coalesce(hours_owed, 0) + v_horas - v_antes, 0) WHERE id = p_employee_id;
  UPDATE public.employee_events
     SET metadata = metadata || jsonb_build_object('conteo', v_conteo, 'hours_worked', v_horas, 'contado_el', now())
   WHERE id = v_ev.id;

  -- Que no espere al cierre de la quincena.
  IF v_conteo = 'POR_REVISAR' AND v_ev.metadata->>'conteo' IS DISTINCT FROM 'POR_REVISAR' THEN
    SELECT array_agg(e.id) INTO v_dest FROM public.employees e
     WHERE e.status = 'ACTIVO' AND (e.role_id = 11 OR e.secondary_role_id = 11);
    PERFORM public.resumen_manana_agregar(v_dest, 'ingreso_en_vacaciones:' || v_ev.id, 31, 'SYSTEM',
      'Ingreso en vacaciones por revisar',
      (SELECT coalesce(e.nombre_corto, e.name) FROM public.employees e WHERE e.id = p_employee_id)
        || ' trabajó el ' || to_char(p_fecha, 'DD/MM/YYYY') || ' y falta una marca. Revísala para contar sus horas.',
      '/auditoria-de-tiempos', jsonb_build_object('origen', 'ingreso-en-vacaciones', 'empleado', p_employee_id, 'dia', p_fecha), true);
  END IF;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.contar_ingreso_en_vacaciones(uuid, date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_contar_ingreso_en_vacaciones()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.contar_ingreso_en_vacaciones(OLD.employee_id, OLD.work_date);
  ELSIF TG_TABLE_NAME = 'timesheets' THEN
    PERFORM public.contar_ingreso_en_vacaciones(NEW.employee_id, NEW.work_date);
  ELSIF TG_TABLE_NAME = 'attendance' THEN
    -- El día de la marca y el de antes: un turno puede cruzar la medianoche.
    PERFORM public.contar_ingreso_en_vacaciones(NEW.employee_id, (NEW.timestamp AT TIME ZONE 'America/El_Salvador')::date);
    PERFORM public.contar_ingreso_en_vacaciones(NEW.employee_id, (NEW.timestamp AT TIME ZONE 'America/El_Salvador')::date - 1);
  ELSE
    PERFORM public.contar_ingreso_en_vacaciones(NEW.employee_id, NEW.date);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- La asistencia del día se guarda igual, y Soporte se entera.
  PERFORM public._errores_anotar('funcion', coalesce(NEW.employee_id, OLD.employee_id), NULL, 'Asistencia', 'contar ingreso en vacaciones',
                                 'No se contaron las horas de un ingreso en vacaciones: ' || SQLERRM, '{}'::jsonb);
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.trg_contar_ingreso_en_vacaciones() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_contar_ingreso_del_dia
  AFTER INSERT OR UPDATE OF regular_hours, overtime_hours, status, is_absent ON public.timesheets
  FOR EACH ROW EXECUTE FUNCTION public.trg_contar_ingreso_en_vacaciones();
CREATE OR REPLACE TRIGGER trg_contar_ingreso_dia_quitado
  AFTER DELETE ON public.timesheets
  FOR EACH ROW EXECUTE FUNCTION public.trg_contar_ingreso_en_vacaciones();
-- Dar por revisada una marca no vuelve a calcular el día: se cuenta aquí.
CREATE OR REPLACE TRIGGER trg_contar_ingreso_al_revisar
  AFTER UPDATE OF details ON public.attendance
  FOR EACH ROW WHEN (NEW.details->>'pendingHRReview' IS DISTINCT FROM OLD.details->>'pendingHRReview')
  EXECUTE FUNCTION public.trg_contar_ingreso_en_vacaciones();
-- Autorizado después de cerrado el día: se cuenta en el momento.
CREATE OR REPLACE TRIGGER trg_contar_ingreso_al_autorizar
  AFTER INSERT ON public.employee_events
  FOR EACH ROW WHEN (NEW.type = 'VACATION_RECALL')
  EXECUTE FUNCTION public.trg_contar_ingreso_en_vacaciones();

-- La vuelta: el evento queda cancelado, las horas se restan y el día vuelve a
-- como estaba, salvo que alguien lo haya cambiado después.
CREATE OR REPLACE FUNCTION public.cancelar_ingreso_en_vacaciones(p_evento uuid, p_motivo text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_motivo text := nullif(btrim(p_motivo), '');
  v_ev     public.employee_events;
  v_total  numeric;
  v_lunes  date;
  v_dow    text;
  v_ahora  jsonb;
  v_volvio boolean := false;
BEGIN
  IF v_motivo IS NULL THEN
    RAISE EXCEPTION 'Escribe el motivo.' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_ev FROM public.employee_events WHERE id = p_evento AND type = 'VACATION_RECALL';
  IF v_ev.id IS NULL THEN
    RAISE EXCEPTION 'No se encontró ese ingreso.' USING ERRCODE = 'P0001';
  END IF;

  -- Primero la persona y después el evento, el mismo orden que al contar. El
  -- evento se vuelve a leer con ella tomada: sus horas pudieron cambiar.
  PERFORM 1 FROM public.employees WHERE id = v_ev.employee_id FOR NO KEY UPDATE;
  SELECT * INTO v_ev FROM public.employee_events
   WHERE id = p_evento AND coalesce(metadata->>'status', '') <> 'CANCELLED' FOR NO KEY UPDATE;
  IF v_ev.id IS NULL THEN
    RAISE EXCEPTION 'Ese ingreso ya estaba cancelado o no tienes permiso.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.employees
     SET hours_owed = greatest(coalesce(hours_owed, 0) - coalesce((v_ev.metadata->>'hours_worked')::numeric, 0), 0)
   WHERE id = v_ev.employee_id RETURNING hours_owed INTO v_total;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No tienes permiso para cancelar el ingreso de esta persona.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.employee_events
     SET metadata = metadata || jsonb_build_object('status', 'CANCELLED', 'cancelledAt', now(),
           'cancelReason', v_motivo, 'cancelledBy', (SELECT public.auth_employee_id()))
   WHERE id = p_evento AND coalesce(metadata->>'status', '') <> 'CANCELLED';
  IF NOT FOUND THEN
    -- Se deshace también la resta.
    RAISE EXCEPTION 'Ese ingreso ya estaba cancelado o no tienes permiso.' USING ERRCODE = 'P0001';
  END IF;

  v_lunes := v_ev.date - (extract(isodow FROM v_ev.date)::int - 1);
  v_dow   := extract(dow FROM v_ev.date)::int::text;
  SELECT er.schedule_data -> v_dow INTO v_ahora FROM public.employee_rosters er
   WHERE er.employee_id = v_ev.employee_id AND er.week_start_date = v_lunes;
  IF v_ahora = v_ev.metadata->'dia' THEN
    PERFORM public.guardar_dia_de_horario(v_ev.employee_id, v_lunes, v_dow,
      CASE WHEN jsonb_typeof(v_ev.metadata->'dia_antes') = 'object' THEN v_ev.metadata->'dia_antes'
           ELSE '{"isOff": true, "shiftId": ""}'::jsonb END);
    v_volvio := true;
  END IF;

  RETURN jsonb_build_object('total', v_total, 'dia_devuelto', v_volvio);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.cancelar_ingreso_en_vacaciones(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancelar_ingreso_en_vacaciones(uuid, text) TO authenticated, service_role;

-- Un ingreso cancelado ya no quita la vacación de ese día, y uno al que la
-- persona no vino tampoco: pasado el día sin una sola marca, sigue de vacaciones.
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
                   WHERE r.employee_id = t.employee_id AND r.type = 'VACATION_RECALL' AND r.date = p_fecha AND coalesce(r.metadata->>'status', '') <> 'CANCELLED'
                     AND (p_fecha >= (now() AT TIME ZONE 'America/El_Salvador')::date
                          OR EXISTS (SELECT 1 FROM public.attendance m WHERE m.employee_id = r.employee_id
                                      AND m.timestamp >= p_fecha::timestamp AT TIME ZONE 'America/El_Salvador'
                                      AND m.timestamp < (p_fecha + 1)::timestamp AT TIME ZONE 'America/El_Salvador'))))
       ORDER BY t.employee_id, array_position(ARRAY['DISABILITY', 'VACATION', 'PERMIT', 'SUSPENSION'], t.tipo)
    )
    SELECT coalesce(json_agg(to_json(u)), '[]'::json) FROM u);
END $function$;

CREATE OR REPLACE FUNCTION public.aviso_turno_de(p_employee uuid, p_dia date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_dow    int := extract(dow FROM p_dia)::int;
  v_semana date := date_trunc('week', p_dia::timestamp)::date;
  v_dia    jsonb;
  v_turno  text;
BEGIN
  IF public.esta_suspendido(p_employee, p_dia) OR EXISTS (
       SELECT 1 FROM public.employee_events ev
        WHERE ev.employee_id = p_employee
          AND ev.type IN ('VACATION', 'DISABILITY', 'PERMIT')
          AND ev.date <= p_dia
          AND coalesce(ev.metadata->>'endDate', ev.date::text) >= p_dia::text
          AND NOT EXISTS (SELECT 1 FROM public.employee_events r
                           WHERE r.employee_id = p_employee
                             AND r.type = 'VACATION_RECALL' AND r.date = p_dia AND coalesce(r.metadata->>'status', '') <> 'CANCELLED')) THEN
    RETURN jsonb_build_object('trabaja', false, 'ausente', true);
  END IF;
  SELECT c.schedule_data INTO v_dia FROM public.schedule_coverage c
   WHERE c.employee_id = p_employee AND c.week_start_date = v_semana AND c.day_of_week = v_dow LIMIT 1;
  IF v_dia IS NULL THEN
    SELECT r.schedule_data -> v_dow::text INTO v_dia FROM public.employee_rosters r
     WHERE r.employee_id = p_employee AND r.week_start_date = v_semana AND r.status = 'PUBLISHED' LIMIT 1;
  END IF;
  IF v_dia IS NULL THEN RETURN NULL; END IF;
  v_turno := nullif(coalesce(v_dia->>'shiftId', v_dia->>'shift_id'), '');
  RETURN public.turno_del_dia(v_dia,
    CASE WHEN v_turno IS NOT NULL THEN (SELECT to_jsonb(s) FROM public.shifts s WHERE s.id::text = v_turno) END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.novedad_impide_marcar(p_employee_id uuid, p_fecha date)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  RETURN (
    SELECT ev.type FROM public.employee_events ev
     WHERE ev.employee_id = p_employee_id
       AND ev.type IN ('VACATION', 'DISABILITY', 'PERMIT', 'SUSPENSION')
       AND public.novedad_cubre_el_dia(ev.type, ev.date, ev.metadata, p_fecha)
       AND NOT (ev.type = 'VACATION' AND (
             (ev.date = p_fecha AND nullif(ev.metadata->>'startTime', '') IS NOT NULL)
          OR (left(ev.metadata->>'endDate', 10) = p_fecha::text AND nullif(ev.metadata->>'endTime', '') IS NOT NULL)
          OR EXISTS (SELECT 1 FROM public.employee_events r
                      WHERE r.employee_id = p_employee_id AND r.type = 'VACATION_RECALL' AND r.date = p_fecha AND coalesce(r.metadata->>'status', '') <> 'CANCELLED')))
     ORDER BY (ev.type = 'SUSPENSION') DESC, ev.date DESC LIMIT 1);
END $function$;

