SET lock_timeout = '5s';

-- Antes de aprobar la planilla, Talento Humano revisa las marcas con alerta. Hoy
-- la quincena se podía cerrar sin mirarlas: la cuenta de lo pendiente sólo veía
-- horas de más, descanso en duda y marcaciones incompletas. Ahora también cuenta
-- (1) las marcas con alerta sin revisar y (2) las correcciones de marcación sin
-- resolver, incluso las que esperan al jefe (3.0; sin ella no hay ninguna).
-- Llegar tarde se ve en la revisión, pero no frena: lo decide «descanso en duda».
DO $h$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('pendientes_de_quincena', 'bebc6dc20dbf1e80cba873be44183d97'),
    ('timesheets_freno_de_cierre', '59c9e2d17bb82785dd2aadea74d8d1b0'),
    ('avisar_cierre_de_quincena', '41cc0770c5183ed83a0c014596da0162')) v(f, m) LOOP
    IF md5(pg_get_functiondef(('public.' || r.f)::regproc)) <> r.m
       AND position('por_revisar' in pg_get_functiondef(('public.' || r.f)::regproc)) = 0 THEN
      RAISE EXCEPTION '% cambió desde que se leyó: rehacer este archivo', r.f;
    END IF;
  END LOOP;
END $h$;

-- Desde cuándo cuenta la asistencia (usuario, 2026-12-14: arranca de cero). La
-- quincena del 16 al 31 de diciembre se paga fuera del portal: sus marcas son
-- pruebas y no se avisan ni frenan. Es la única copia en la base;
-- `consolidate-timesheets` la lee de aquí desde que llega el paquete de planilla.
CREATE OR REPLACE FUNCTION public.asistencia_desde()
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$ SELECT DATE '2027-01-01' $function$;

-- Gemela de `isPendingPunch` (src/utils/quincena.js): se mueven juntas.
CREATE OR REPLACE FUNCTION public.marcacion_con_alerta(p_detalles jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(p_detalles->>'pendingHRReview', '') NOT IN ('', 'false', '0')
      -- Salió antes de su hora con la salida normal: el kiosco lo anota sin alerta.
      OR (jsonb_typeof(p_detalles->'salidaTemprana') = 'object'
          AND coalesce(p_detalles->>'hrReviewedAt', '') = '' AND coalesce(p_detalles->>'confirmedAt', '') = '');
$function$;

-- El día de trabajo de una marca: la salida de antes de las 8:00 a. m. cierra el
-- turno que empezó el día anterior.
CREATE OR REPLACE FUNCTION public.dia_de_la_marca(p_momento timestamptz, p_tipo text)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT (p_momento AT TIME ZONE 'America/El_Salvador')::date
       - CASE WHEN p_tipo IN ('OUT', 'OUT_EXTRA', 'OUT_EARLY') AND (p_momento AT TIME ZONE 'America/El_Salvador')::time < '08:00' THEN 1 ELSE 0 END;
$function$;

-- La lista de lo que falta: la cuenta sale de aquí, así el número y la lista no
-- pueden decir cosas distintas. INVOKER: la pantalla ve lo que su permiso deja; el
-- freno y el aviso la llaman como dueños y ven todo. json: sin el tope de 1000.
CREATE OR REPLACE FUNCTION public.asistencia_por_resolver(p_desde date, p_hasta date, p_employee_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS json
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT json_build_object(
    'marcas', (
      SELECT coalesce(json_agg(json_build_object('id', a.id, 'employee_id', a.employee_id, 'dia', public.dia_de_la_marca(a.timestamp, a.type),
                                                 'timestamp', a.timestamp, 'type', a.type, 'details', a.details) ORDER BY a.timestamp, a.id), '[]'::json)
        FROM public.attendance a
       WHERE a.timestamp >= greatest(p_desde, public.asistencia_desde())::timestamp AT TIME ZONE 'America/El_Salvador'
         AND a.timestamp < (p_hasta + 1)::timestamp AT TIME ZONE 'America/El_Salvador' + interval '8 hours'
         AND public.dia_de_la_marca(a.timestamp, a.type) BETWEEN greatest(p_desde, public.asistencia_desde()) AND p_hasta
         AND public.marcacion_con_alerta(a.details)
         AND (p_employee_ids IS NULL OR a.employee_id = ANY (p_employee_ids))),
    'correcciones', (
      SELECT coalesce(json_agg(json_build_object('id', r.id, 'employee_id', r.employee_id, 'dia', d.dia,
                                                 'marca', r.metadata->>'marca_texto', 'hora_antes', r.metadata->>'hora_antes', 'hora_despues', r.metadata->>'hora_despues',
                                                 'espera_al_jefe', r.current_level = 1) ORDER BY d.dia, r.created_at), '[]'::json)
        FROM public.approval_requests r
       CROSS JOIN LATERAL (SELECT CASE WHEN pg_input_is_valid(r.metadata->>'despues_ts', 'timestamptz')
                                       THEN public.dia_de_la_marca((r.metadata->>'despues_ts')::timestamptz, r.metadata->>'tipo')
                                       WHEN pg_input_is_valid(r.metadata->>'date', 'date') THEN (r.metadata->>'date')::date END) d(dia)
       WHERE r.type = 'ATTENDANCE_CORRECTION' AND r.status = 'PENDING'
         AND d.dia BETWEEN greatest(p_desde, public.asistencia_desde()) AND p_hasta
         AND (p_employee_ids IS NULL OR r.employee_id = ANY (p_employee_ids))));
$function$;

REVOKE EXECUTE ON FUNCTION public.asistencia_desde(), public.marcacion_con_alerta(jsonb), public.dia_de_la_marca(timestamptz, text), public.asistencia_por_resolver(date, date, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.asistencia_desde(), public.marcacion_con_alerta(jsonb), public.dia_de_la_marca(timestamptz, text), public.asistencia_por_resolver(date, date, uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pendientes_de_quincena(p_desde date, p_hasta date, p_employee_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_extra  integer;
  v_inc    integer;
  v_desc   integer;
  v_res    json;
  v_marcas integer;
  v_corr   integer;
BEGIN
  SELECT count(*) INTO v_extra
    FROM public.timesheets t
   WHERE t.work_date BETWEEN p_desde AND p_hasta
     AND coalesce(t.overtime_hours, 0) > 0
     AND t.extra_decision IS NULL
     AND (p_employee_ids IS NULL OR t.employee_id = ANY (p_employee_ids));

  SELECT count(*) INTO v_inc
    FROM public.timesheets t
   WHERE t.work_date BETWEEN p_desde AND p_hasta
     AND t.status = 'INCOMPLETE'
     AND (p_employee_ids IS NULL OR t.employee_id = ANY (p_employee_ids));

  -- Las semanas cuyo domingo cae en la quincena: se leen desde su lunes.
  SELECT count(*) INTO v_desc
    FROM (
      SELECT t.employee_id,
             (t.work_date - ((extract(isodow FROM t.work_date)::int - 1)))::date AS semana,
             sum(coalesce(t.late_minutes, 0)) AS tarde,
             bool_or(coalesce(t.is_absent, false) AND coalesce(t.absence_type, '') = '') AS incompleta
        FROM public.timesheets t
       WHERE t.work_date BETWEEN (p_desde - ((extract(isodow FROM p_desde)::int - 1))) AND p_hasta
         AND (p_employee_ids IS NULL OR t.employee_id = ANY (p_employee_ids))
       GROUP BY 1, 2
    ) s
   WHERE (s.semana + 6) BETWEEN p_desde AND p_hasta
     AND (s.tarde > 10 OR s.incompleta)
     AND NOT EXISTS (SELECT 1 FROM public.descanso_semanal_decisiones d
                      WHERE d.employee_id = s.employee_id AND d.semana = s.semana);

  -- Marcas con alerta y correcciones pedidas: la misma lista que ve la pantalla.
  v_res    := public.asistencia_por_resolver(p_desde, p_hasta, p_employee_ids);
  v_marcas := json_array_length(v_res->'marcas');
  v_corr   := json_array_length(v_res->'correcciones');

  RETURN json_build_object(
    'horas_extra', v_extra,
    'descanso',    v_desc,
    'incompletas', v_inc,
    'por_revisar', v_marcas,
    'correcciones', v_corr,
    'total',       v_extra + v_desc + v_inc + v_marcas + v_corr);
END;
$function$;

CREATE OR REPLACE FUNCTION public.timesheets_freno_de_cierre()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_q    record;
  v_p    json;
  v_txt  text;
BEGIN
  -- Aprobar una marcación incompleta tal cual: se corrige, no se aprueba.
  IF EXISTS (SELECT 1 FROM nuevas n JOIN viejas o ON o.id = n.id
              WHERE n.status = 'APPROVED' AND o.status = 'INCOMPLETE') THEN
    RAISE EXCEPTION 'No se puede cerrar la quincena: hay marcaciones incompletas. Corrígelas primero en Auditoría de tiempos.'
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_q IN
    SELECT q.desde, q.hasta, array_agg(DISTINCT q.employee_id) AS personas
      FROM (
        SELECT n.employee_id,
               CASE WHEN extract(day FROM n.work_date) <= 15 THEN date_trunc('month', n.work_date)::date
                    ELSE (date_trunc('month', n.work_date) + interval '15 days')::date END AS desde,
               CASE WHEN extract(day FROM n.work_date) <= 15 THEN (date_trunc('month', n.work_date) + interval '14 days')::date
                    ELSE (date_trunc('month', n.work_date) + interval '1 month - 1 day')::date END AS hasta
          FROM nuevas n JOIN viejas o ON o.id = n.id
         WHERE n.status = 'APPROVED' AND o.status IS DISTINCT FROM 'APPROVED'
      ) q
     GROUP BY q.desde, q.hasta
  LOOP
    v_p := public.pendientes_de_quincena(v_q.desde, v_q.hasta, v_q.personas);
    IF (v_p->>'total')::int > 0 THEN
      v_txt := concat_ws(', ',
        CASE WHEN (v_p->>'horas_extra')::int > 0 THEN (v_p->>'horas_extra') || ' con horas de más' END,
        CASE WHEN (v_p->>'descanso')::int > 0 THEN (v_p->>'descanso') || ' con el descanso en duda' END,
        CASE WHEN (v_p->>'incompletas')::int > 0 THEN (v_p->>'incompletas') || ' con marcación incompleta' END,
        CASE WHEN (v_p->>'por_revisar')::int > 0 THEN (v_p->>'por_revisar') || CASE WHEN (v_p->>'por_revisar')::int = 1 THEN ' marcación por revisar' ELSE ' marcaciones por revisar' END END,
        CASE WHEN (v_p->>'correcciones')::int > 0 THEN (v_p->>'correcciones') || CASE WHEN (v_p->>'correcciones')::int = 1 THEN ' corrección sin resolver' ELSE ' correcciones sin resolver' END END);
      RAISE EXCEPTION 'No se puede cerrar la quincena: quedan % por resolver (%). Resuélvelo en Auditoría de tiempos.',
        (v_p->>'total'), v_txt
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.avisar_cierre_de_quincena(p_hoy date DEFAULT NULL::date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_hoy    date := coalesce(p_hoy, (now() AT TIME ZONE 'America/El_Salvador')::date);
  v_desde  date;
  v_cierre date;
  v_p      json;
  v_n      integer;
  v_dest   uuid[];
  v_det    text;
BEGIN
  IF extract(day FROM v_hoy) <= 15 THEN
    v_desde  := date_trunc('month', v_hoy)::date;
    v_cierre := v_desde + 14;
  ELSE
    v_desde  := (date_trunc('month', v_hoy) + interval '15 days')::date;
    v_cierre := (date_trunc('month', v_hoy) + interval '1 month - 1 day')::date;
  END IF;
  IF (v_cierre - v_hoy) NOT IN (3, 0) THEN
    RETURN 0;
  END IF;

  v_p := public.pendientes_de_quincena(v_desde, v_cierre);
  v_n := (v_p->>'total')::int;
  IF v_n = 0 THEN
    RETURN 0;
  END IF;

  SELECT array_agg(DISTINCT e.id) INTO v_dest
    FROM public.employees e
   WHERE e.status = 'ACTIVO'
     AND EXISTS (SELECT 1 FROM public.role_permissions rp
                  WHERE rp.role_id IN (e.role_id, e.secondary_role_id)
                    AND rp.module_key = 'time_audit' AND rp.can_edit);

  v_det := concat_ws(', ',
    CASE WHEN (v_p->>'horas_extra')::int > 0 THEN (v_p->>'horas_extra') || ' ' ||
      CASE WHEN (v_p->>'horas_extra')::int = 1 THEN 'día con horas de más' ELSE 'días con horas de más' END END,
    CASE WHEN (v_p->>'descanso')::int > 0 THEN (v_p->>'descanso') || ' ' ||
      CASE WHEN (v_p->>'descanso')::int = 1 THEN 'semana con el descanso en duda' ELSE 'semanas con el descanso en duda' END END,
    CASE WHEN (v_p->>'incompletas')::int > 0 THEN (v_p->>'incompletas') || ' ' ||
      CASE WHEN (v_p->>'incompletas')::int = 1 THEN 'marcación incompleta' ELSE 'marcaciones incompletas' END END,
    CASE WHEN (v_p->>'por_revisar')::int > 0 THEN (v_p->>'por_revisar') || ' ' ||
      CASE WHEN (v_p->>'por_revisar')::int = 1 THEN 'marcación por revisar' ELSE 'marcaciones por revisar' END END,
    CASE WHEN (v_p->>'correcciones')::int > 0 THEN (v_p->>'correcciones') || ' ' ||
      CASE WHEN (v_p->>'correcciones')::int = 1 THEN 'corrección de marcación sin resolver' ELSE 'correcciones de marcación sin resolver' END END);

  IF v_dest IS NULL OR array_length(v_dest, 1) IS NULL THEN
    INSERT INTO public.audit_logs (action, target_id, user_name, source, severity, details)
    VALUES ('CIERRE_QUINCENA_SIN_DESTINATARIOS', v_desde::text, 'Vigilante', 'SYSTEM', 'CRITICAL',
            jsonb_build_object('cierre', v_cierre, 'pendientes', v_p::jsonb));
    RETURN 0;
  END IF;

  RETURN public.notify_employees(
    v_dest, 'CIERRE_QUINCENA',
    'La quincena cierra el ' || extract(day FROM v_cierre) || ': '
      || CASE WHEN v_n = 1 THEN 'queda 1 decisión' ELSE 'quedan ' || v_n || ' decisiones' END,
    initcap(substr(v_det, 1, 1)) || substr(v_det, 2) || '. Resuélvelo en Auditoría de tiempos para poder cerrarla.',
    '/auditoria-de-tiempos',
    jsonb_build_object('desde', v_desde, 'cierre', v_cierre, 'pendientes', v_p::jsonb,
                       'check_key', 'cierre_quincena:' || v_desde || ':' || v_hoy),
    true, NULL);
END;
$function$;
