SET lock_timeout = '5s';
-- Aviso diario a Talento Humano en su resumen de la mañana (decisión del
-- usuario, 2026-12-14: «que le llegue en su resumen diario», sin aviso
-- aparte). Lo de AYER: marcas que esperan su revisión, salidas que se
-- marcaron solas, ausencias, y «marcas para mirar» — la alternativa sin
-- hardware al carné que se puede copiar:
--   · marcó en un día en que su horario dice que no trabaja (sin autorización);
--   · marcó en una sucursal que no es la suya, ni una asignada, ni una cobertura;
--   · dos personas distintas en el mismo equipo en menos de 30 s.
-- Corre 08:20 SV: la consolidación (02:00 SV) ya escribió el día y el
-- resumen sale 08:45.

-- jsonb-agg: tres listas de personas de UN día (un puñado de filas), no una carga.
CREATE OR REPLACE FUNCTION public.asistencia_marcas_para_mirar(p_dia date)
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  WITH m AS (
    SELECT a.id, a.employee_id, a.timestamp, a.type, a.details,
           nullif(a.details #>> '{kiosco,branch_id}', '')::bigint AS branch_id,
           nullif(a.details #>> '{kiosco,device_id}', '')         AS device_id,
           (a.timestamp AT TIME ZONE 'America/El_Salvador')       AS local
      FROM public.attendance a
     WHERE a.timestamp >= (p_dia::timestamp AT TIME ZONE 'America/El_Salvador')
       AND a.timestamp <  ((p_dia + 1)::timestamp AT TIME ZONE 'America/El_Salvador')
       AND NOT (a.details ? 'autoInserted')
  ),
  sin_turno AS (
    -- Sin horario publicado esa semana no se juzga: «sin horario» no es «libre».
    SELECT DISTINCT m.employee_id
      FROM m
      CROSS JOIN LATERAL (SELECT coalesce(
               (SELECT c.schedule_data FROM public.schedule_coverage c
                 WHERE c.employee_id = m.employee_id AND c.week_start_date = date_trunc('week', m.local)::date
                   AND c.day_of_week = extract(dow FROM m.local)::int LIMIT 1),
               (SELECT r.schedule_data -> extract(dow FROM m.local)::int::text FROM public.employee_rosters r
                 WHERE r.employee_id = m.employee_id AND r.week_start_date = date_trunc('week', m.local)::date
                   AND r.status = 'PUBLISHED' LIMIT 1)) AS dia) d
     WHERE NOT (m.details ? 'autorizacionServidor')
       AND d.dia IS NOT NULL
       AND NOT coalesce((public.turno_del_dia(d.dia, NULL) ->> 'trabaja')::boolean, false)
  ),
  otra_sucursal AS (
    SELECT DISTINCT m.employee_id
      FROM m JOIN public.employees e ON e.id = m.employee_id
     WHERE m.branch_id IS NOT NULL
       AND m.branch_id IS DISTINCT FROM e.branch_id
       AND NOT EXISTS (SELECT 1 FROM public.employee_branches eb
                        WHERE eb.employee_id = e.id AND eb.branch_id = m.branch_id)
       AND NOT EXISTS (SELECT 1 FROM public.schedule_coverage sc
                        WHERE sc.employee_id = e.id AND sc.coverage_branch_id = m.branch_id
                          AND sc.week_start_date = date_trunc('week', m.local)::date)
  ),
  mismo_equipo AS (
    SELECT DISTINCT x.employee_id
      FROM m x JOIN m y
        ON y.device_id = x.device_id AND y.employee_id <> x.employee_id
       AND abs(extract(epoch FROM (y.timestamp - x.timestamp))) < 30
     WHERE x.device_id IS NOT NULL
  )
  SELECT jsonb_build_object(
    'sin_turno',     coalesce((SELECT jsonb_agg(employee_id) FROM sin_turno), '[]'),
    'otra_sucursal', coalesce((SELECT jsonb_agg(employee_id) FROM otra_sucursal), '[]'),
    'mismo_equipo',  coalesce((SELECT jsonb_agg(employee_id) FROM mismo_equipo), '[]'));
$f$;
REVOKE EXECUTE ON FUNCTION public.asistencia_marcas_para_mirar(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asistencia_marcas_para_mirar(date) TO service_role;

CREATE OR REPLACE FUNCTION public.avisar_asistencia_de_ayer(p_solo_ver boolean DEFAULT false)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE
  v_ayer    date := (now() AT TIME ZONE 'America/El_Salvador')::date - 1;
  v_desde   timestamptz := v_ayer::timestamp AT TIME ZONE 'America/El_Salvador';
  v_hasta   timestamptz := (v_ayer + 1)::timestamp AT TIME ZONE 'America/El_Salvador';
  v_revisar int;
  v_solas   int;
  v_ausen   int;
  v_mirar   jsonb;
  v_n_mirar int;
  v_lineas  text[] := ARRAY[]::text[];
  v_titulo  text[] := ARRAY[]::text[];
  v_dest    uuid[];
  v_meta    jsonb;
BEGIN
  SELECT count(*) INTO v_revisar FROM public.attendance a
   WHERE a.timestamp >= v_desde AND a.timestamp < v_hasta
     AND coalesce(a.details ->> 'pendingHRReview', '') NOT IN ('', 'false', '0');
  SELECT count(*) FILTER (WHERE t.status = 'AUTO_PUNCHED'),
         count(*) FILTER (WHERE t.is_absent)
    INTO v_solas, v_ausen
    FROM public.timesheets t WHERE t.work_date = v_ayer;
  v_mirar := public.asistencia_marcas_para_mirar(v_ayer);
  v_n_mirar := jsonb_array_length(v_mirar->'sin_turno') + jsonb_array_length(v_mirar->'otra_sucursal')
             + jsonb_array_length(v_mirar->'mismo_equipo');

  IF v_revisar + v_solas + v_ausen + v_n_mirar = 0 THEN
    RETURN jsonb_build_object('dia', v_ayer, 'nada', true);
  END IF;

  IF v_revisar > 0 THEN
    v_titulo := v_titulo || (v_revisar || ' por revisar');
    v_lineas := v_lineas || (v_revisar || CASE WHEN v_revisar = 1 THEN ' marca espera' ELSE ' marcas esperan' END || ' tu revisión.');
  END IF;
  IF v_ausen > 0 THEN
    v_titulo := v_titulo || (v_ausen || CASE WHEN v_ausen = 1 THEN ' ausencia' ELSE ' ausencias' END);
    v_lineas := v_lineas || (v_ausen || CASE WHEN v_ausen = 1 THEN ' persona no marcó' ELSE ' personas no marcaron' END || ' en un día de turno.');
  END IF;
  IF v_solas > 0 THEN
    v_titulo := v_titulo || (v_solas || CASE WHEN v_solas = 1 THEN ' salida sin marcar' ELSE ' salidas sin marcar' END);
    v_lineas := v_lineas || (v_solas || CASE WHEN v_solas = 1 THEN ' salida se puso sola' ELSE ' salidas se pusieron solas' END || ' a la hora del turno.');
  END IF;
  IF v_n_mirar > 0 THEN
    v_titulo := v_titulo || (v_n_mirar || ' para mirar');
    IF jsonb_array_length(v_mirar->'sin_turno') > 0 THEN
      v_lineas := v_lineas || ('Para mirar: ' || jsonb_array_length(v_mirar->'sin_turno') || ' marcó sin turno ese día.');
    END IF;
    IF jsonb_array_length(v_mirar->'otra_sucursal') > 0 THEN
      v_lineas := v_lineas || ('Para mirar: ' || jsonb_array_length(v_mirar->'otra_sucursal') || ' marcó en una sucursal que no es la suya.');
    END IF;
    IF jsonb_array_length(v_mirar->'mismo_equipo') > 0 THEN
      v_lineas := v_lineas || ('Para mirar: ' || jsonb_array_length(v_mirar->'mismo_equipo') || ' marcaron en el mismo equipo con menos de 30 segundos de diferencia.');
    END IF;
  END IF;

  v_meta := jsonb_build_object('origen', 'asistencia-de-ayer', 'dia', v_ayer, 'por_revisar', v_revisar,
                               'ausencias', v_ausen, 'salidas_solas', v_solas, 'para_mirar', v_mirar);
  IF p_solo_ver THEN
    RETURN v_meta || jsonb_build_object('titulo', 'Asistencia de ayer: ' || array_to_string(v_titulo, ', '),
                                        'cuerpo', array_to_string(v_lineas, E'\n'));
  END IF;

  -- Talento Humano: el cargo, por su id (11).
  SELECT array_agg(e.id) INTO v_dest FROM public.employees e
   WHERE e.status = 'ACTIVO' AND (e.role_id = 11 OR e.secondary_role_id = 11);
  IF coalesce(array_length(v_dest, 1), 0) > 0 THEN
    PERFORM public.resumen_manana_agregar(
      v_dest, 'asistencia_de_ayer', 30, 'SYSTEM',
      'Asistencia de ayer: ' || array_to_string(v_titulo, ', '),
      array_to_string(v_lineas, E'\n'), '/auditoria-de-tiempos', v_meta, true);
  END IF;
  INSERT INTO public.audit_logs (action, target_id, user_name, source, severity, details)
  VALUES ('AVISO_ASISTENCIA_DE_AYER', v_ayer::text, 'Vigilante', 'SYSTEM', 'INFO',
          v_meta || jsonb_build_object('avisados', coalesce(array_length(v_dest, 1), 0)));
  RETURN v_meta;
END $f$;
REVOKE EXECUTE ON FUNCTION public.avisar_asistencia_de_ayer(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.avisar_asistencia_de_ayer(boolean) TO service_role;

SELECT cron.schedule('avisar-asistencia-de-ayer-0820-sv', '20 14 * * *', 'SELECT public.avisar_asistencia_de_ayer()');
