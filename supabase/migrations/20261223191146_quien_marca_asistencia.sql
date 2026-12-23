SET lock_timeout = '5s';

-- Freno: si alguna de las dos cambió desde que se leyó, no se pisa.
DO $h$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('asistencia_exigir_entrada', '4d97c6e67cb22ca4add195b7020acf39'),
    ('asistencia_marcas_para_mirar', '6d0ca4b5a7eb628fe6a268783a7deca7')
  ) v(nombre, huella) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = f.nombre
                     AND (md5(pg_get_functiondef(p.oid)) = f.huella OR p.prosrc ~ 'marca_asistencia_el|quienes_no_marcan')) THEN
      RAISE EXCEPTION '% cambió desde que se leyó: rehacer este archivo con armar.py', f.nombre;
    END IF;
  END LOOP;
END $h$;

-- ¿Esta persona marca asistencia? Por su contrato hay quien cumple su horario
-- sin marcarlo (2026-12-23). Se guardan TODOS los cambios con su fecha: al
-- recalcular un día viejo vale lo que regía ese día. Sin cambios, marca.
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS marca_periodos  jsonb CHECK (marca_periodos IS NULL OR jsonb_typeof(marca_periodos) = 'array'),
  ADD COLUMN IF NOT EXISTS no_marca_motivo text;
COMMENT ON COLUMN public.employees.marca_periodos IS 'Lista de cambios desde/marca, en orden. Sólo la escribe poner_marca_asistencia; se lee con marca_asistencia_el y quienes_no_marcan.';

CREATE OR REPLACE FUNCTION public.marca_en_periodos(p_periodos jsonb, p_fecha date)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, extensions AS $$
  SELECT coalesce((SELECT (x->>'marca')::boolean FROM jsonb_array_elements(coalesce(p_periodos, '[]'::jsonb)) x
                    WHERE (x->>'desde')::date <= p_fecha ORDER BY (x->>'desde')::date DESC LIMIT 1), true);
$$;

CREATE OR REPLACE FUNCTION public.marca_asistencia_el(p_empleado uuid, p_fecha date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT coalesce((SELECT public.marca_en_periodos(e.marca_periodos, p_fecha) FROM public.employees e WHERE e.id = p_empleado), true);
$$;

CREATE OR REPLACE FUNCTION public.quienes_no_marcan(p_fecha date)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT e.id FROM public.employees e
   WHERE e.marca_periodos IS NOT NULL AND NOT public.marca_en_periodos(e.marca_periodos, p_fecha);
$$;

-- El motivo lo ve la propia persona y quien ve los datos de Personal.
CREATE OR REPLACE FUNCTION public.motivo_de_no_marcar(p_empleado uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT e.no_marca_motivo FROM public.employees e
   WHERE e.id = p_empleado AND (e.id = (SELECT public.auth_employee_id())
      OR (SELECT public.auth_has_module_permission('staff_list', 'can_view'))
      OR (SELECT public.auth_has_module_permission('staff_detail', 'can_view'))
      OR (SELECT public.auth_has_module_permission('datos_personales', 'can_view')));
$$;
REVOKE EXECUTE ON FUNCTION public.motivo_de_no_marcar(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.motivo_de_no_marcar(uuid) TO authenticated, service_role;

-- Va DESPUÉS de 7_datos_personales: los períodos son de los que cualquiera ve;
-- el motivo es personal y sale de su función.
DO $reg$
DECLARE v_def text := pg_get_functiondef('public.regrant_employees_columns'::regproc);
        v_de  text := $t$'nombre_corto']$t$;
BEGIN
  IF v_def LIKE '%marca_periodos%' THEN RETURN; END IF;
  IF length(v_def) - length(replace(v_def, v_de, '')) <> length(v_de) THEN
    RAISE EXCEPTION 'Falta aplicar antes 7_datos_personales, o su lista cambió';
  END IF;
  EXECUTE replace(v_def, v_de, $t$'nombre_corto', 'marca_periodos']$t$);
END $reg$;

-- La vista se arma desde la viva. Sin GRANT de escritura a propósito: sólo la
-- función escribe, que firma y anota.
DO $mig$
DECLARE
  v_def text := pg_get_viewdef('public.employees_safe'::regclass, true);
  v_de  text := chr(10) || '   FROM employees e' || chr(10);
BEGIN
  IF v_def LIKE '%marca_periodos%' THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, v_de, ''))) <> length(v_de) THEN
    RAISE EXCEPTION 'employees_safe cambió: no se encontró dónde agregar las columnas';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.employees_safe WITH (security_invoker = true) AS ' || replace(v_def, v_de,
    ', e.marca_periodos, CASE WHEN e.marca_periodos IS NOT NULL THEN public.motivo_de_no_marcar(e.id) END AS marca_motivo' || v_de);
END $mig$;

-- Cambiarlo: quien edita el Listado, nunca para sí. «Desde esta fecha en
-- adelante»: reemplaza lo programado después y no toca lo de antes. `null`
-- (siempre) sólo si la persona no tiene días calculados.
CREATE OR REPLACE FUNCTION public.poner_marca_asistencia(p_empleado uuid, p_marca boolean, p_motivo text DEFAULT NULL, p_desde date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_quien  uuid := public.auth_employee_id();
  v_hoy    date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_e      public.employees%ROWTYPE;
  v_motivo text := nullif(btrim(p_motivo), '');
  v_desde  date := coalesce(p_desde, date '2000-01-01');
  v_nuevo  jsonb;
BEGIN
  IF v_quien IS NULL OR NOT public.auth_no_bloqueado()
     OR NOT public.auth_has_module_permission('staff_list', 'can_edit') THEN
    RAISE EXCEPTION 'No tienes permiso para cambiar quién marca asistencia.' USING ERRCODE = '42501';
  END IF;
  IF p_empleado = v_quien THEN
    RAISE EXCEPTION 'No puedes cambiar tu propia asistencia. Pídelo a otra persona.' USING ERRCODE = '42501';
  END IF;
  IF p_marca IS NULL THEN RAISE EXCEPTION 'Elige si marca asistencia o no.'; END IF;
  SELECT * INTO v_e FROM public.employees e WHERE e.id = p_empleado FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró a la persona.'; END IF;
  IF public.auth_module_scope('staff_list') <> 'ALL' AND v_e.branch_id IS DISTINCT FROM public.auth_employee_branch_id() THEN
    RAISE EXCEPTION 'Sólo puedes cambiar a personas de tu sucursal.' USING ERRCODE = '42501';
  END IF;
  IF NOT p_marca AND v_motivo IS NULL THEN RAISE EXCEPTION 'Escribe por qué no marca asistencia.'; END IF;
  IF p_desde < v_hoy THEN RAISE EXCEPTION 'Elige hoy o una fecha después.'; END IF;
  IF p_desde IS NULL AND EXISTS (SELECT 1 FROM public.timesheets t WHERE t.employee_id = p_empleado) THEN
    RAISE EXCEPTION 'Esta persona ya tiene días calculados. Elige desde qué fecha.';
  END IF;

  SELECT coalesce(jsonb_agg(x ORDER BY (x->>'desde')::date), '[]'::jsonb) INTO v_nuevo
    FROM jsonb_array_elements(coalesce(v_e.marca_periodos, '[]'::jsonb)) x WHERE (x->>'desde')::date < v_desde;
  -- Si ya regía eso mismo, no hace falta otro cambio.
  IF public.marca_en_periodos(v_nuevo, v_desde) <> p_marca THEN
    v_nuevo := v_nuevo || jsonb_build_object('desde', v_desde, 'marca', p_marca);
  END IF;
  IF v_nuevo = '[]'::jsonb THEN v_nuevo := NULL; END IF;
  v_motivo := CASE WHEN v_nuevo IS NULL THEN NULL WHEN p_marca THEN v_e.no_marca_motivo ELSE v_motivo END;
  IF v_nuevo IS NOT DISTINCT FROM v_e.marca_periodos AND v_motivo IS NOT DISTINCT FROM v_e.no_marca_motivo THEN
    RETURN jsonb_build_object('ok', true, 'sin_cambio', true, 'periodos', v_nuevo, 'motivo', v_motivo);
  END IF;

  UPDATE public.employees SET marca_periodos = v_nuevo, no_marca_motivo = v_motivo WHERE id = p_empleado;
  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity, branch_id)
  VALUES (v_quien, (SELECT e.name FROM public.employees e WHERE e.id = v_quien), 'MARCA_ASISTENCIA_CAMBIADA', p_empleado::text,
          jsonb_build_object('empleado', v_e.name, 'marca', p_marca, 'desde', p_desde, 'motivo', v_motivo,
                             'antes', v_e.marca_periodos, 'ahora', v_nuevo), 'ADMIN_PANEL', 'WARNING', v_e.branch_id);
  RETURN jsonb_build_object('ok', true, 'periodos', v_nuevo, 'motivo', v_motivo);
END $$;

REVOKE EXECUTE ON FUNCTION public.marca_en_periodos(jsonb, date) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.marca_en_periodos(jsonb, date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.marca_asistencia_el(uuid, date), public.quienes_no_marcan(date) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.marca_asistencia_el(uuid, date), public.quienes_no_marcan(date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.poner_marca_asistencia(uuid, boolean, text, date) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.poner_marca_asistencia(uuid, boolean, text, date) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.asistencia_exigir_entrada(p_employee uuid, p_que text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_local timestamp := now() AT TIME ZONE 'America/El_Salvador';
  v_dow   int := extract(dow FROM v_local)::int;
  v_dia   jsonb;
  v_turno jsonb;
  v_ult   text;
  v_msg   text;
BEGIN
  -- Quien no marca asistencia no tiene entrada que pedirle.
  IF NOT public.marca_asistencia_el(p_employee, v_local::date) THEN RETURN; END IF;
  v_dia := coalesce(
    (SELECT c.schedule_data FROM public.schedule_coverage c
      WHERE c.employee_id = p_employee AND c.week_start_date = date_trunc('week', v_local)::date
        AND c.day_of_week = v_dow LIMIT 1),
    (SELECT r.schedule_data -> v_dow::text FROM public.employee_rosters r
      WHERE r.employee_id = p_employee AND r.week_start_date = date_trunc('week', v_local)::date
        AND r.status = 'PUBLISHED' LIMIT 1));
  IF v_dia IS NULL THEN RETURN; END IF;
  v_turno := public.turno_del_dia(v_dia,
    (SELECT to_jsonb(s) FROM public.shifts s
      WHERE s.id::text = coalesce(v_dia ->> 'shiftId', v_dia ->> 'shift_id')));
  IF NOT coalesce((v_turno->>'trabaja')::boolean, false) THEN RETURN; END IF;

  SELECT a.type INTO v_ult FROM public.attendance a
   WHERE a.employee_id = p_employee AND a.timestamp > now() - interval '16 hours' AND a.timestamp <= now()
   ORDER BY a.timestamp DESC, a.id DESC LIMIT 1;
  IF v_ult IN ('IN', 'IN_LUNCH', 'IN_LACTATION', 'IN_RETURN', 'IN_EXTRA') THEN RETURN; END IF;

  v_msg := CASE
    WHEN v_ult IN ('OUT_LUNCH', 'OUT_LACTATION') THEN 'Estás en tu pausa. Marca tu regreso primero.'
    WHEN v_ult IN ('OUT_BUSINESS', 'OUT_EARLY') THEN 'Marca tu regreso primero.'
    WHEN v_ult IN ('OUT', 'OUT_EXTRA') THEN 'Ya marcaste tu salida. Marca tu entrada para seguir.'
    ELSE 'Marca tu entrada primero.' END;

  IF public.sec_exige('venta_exige_entrada_marcada') THEN
    RAISE EXCEPTION '%', v_msg USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity)
  VALUES (p_employee, (SELECT e.name FROM public.employees e WHERE e.id = p_employee),
          'VENTA_SIN_ENTRADA_MARCADA', p_employee::text,
          jsonb_build_object('que', p_que, 'ultima_marca', v_ult, 'turno_inicio', v_turno->>'inicio'),
          'SYSTEM', 'WARNING');
END $function$;

CREATE OR REPLACE FUNCTION public.asistencia_marcas_para_mirar(p_dia date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH m AS (
    SELECT a.id, a.employee_id, a.timestamp, a.type, a.details,
           nullif(a.details #>> '{kiosco,branch_id}', '')::bigint AS branch_id,
           nullif(a.details #>> '{kiosco,device_id}', '')         AS device_id,
           (a.timestamp AT TIME ZONE 'America/El_Salvador')       AS local
      FROM public.attendance a
     WHERE a.timestamp >= (p_dia::timestamp AT TIME ZONE 'America/El_Salvador')
       AND a.timestamp <  ((p_dia + 1)::timestamp AT TIME ZONE 'America/El_Salvador')
       AND NOT (a.details ? 'autoInserted')
       AND a.employee_id NOT IN (SELECT q.id FROM public.quienes_no_marcan(p_dia) q(id))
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
$function$;

NOTIFY pgrst, 'reload schema';

-- jsonb-agg: listas de pocas personas por día (o los cambios de una sola persona), no un payload grande.
