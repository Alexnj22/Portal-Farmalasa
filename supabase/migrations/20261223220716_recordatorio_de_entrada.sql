SET lock_timeout = '5s';
-- Va DESPUÉS de 4_quien_marca_asistencia.
DO $h$ BEGIN
  IF md5(pg_get_functiondef('public.asistencia_exigir_entrada'::regproc)) <> 'd7040a7989dff5f8a493851363fd0eac'
     AND to_regprocedure('public.asistencia_entrada_pendiente(uuid)') IS NULL THEN
    RAISE EXCEPTION 'asistencia_exigir_entrada no es la de quien-marca: aplicar ésa antes, o rehacer este archivo';
  END IF;
END $h$;

-- Las sucursales que ya exigen mientras la regla está en «avisar». En «observar»
-- la lista no cuenta (es la marcha atrás), y en «exigir» exigen todas.
ALTER TABLE public.security_config ADD COLUMN IF NOT EXISTS sucursales_que_exigen bigint[];
COMMENT ON COLUMN public.security_config.sucursales_que_exigen IS 'Con estado «avisar»: sucursales donde la regla ya exige. Hoy sólo la lee venta_exige_entrada_marcada.';

CREATE OR REPLACE FUNCTION public.security_config_sucursales_existen()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(NEW.sucursales_que_exigen) x WHERE x IS NULL OR NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = x)) THEN
    RAISE EXCEPTION 'Una de las sucursales de la lista no existe.';
  END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.security_config_sucursales_existen() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS security_config_sucursales_existen ON public.security_config;
CREATE TRIGGER security_config_sucursales_existen BEFORE INSERT OR UPDATE OF sucursales_que_exigen ON public.security_config
  FOR EACH ROW EXECUTE FUNCTION public.security_config_sucursales_existen();

-- El juez único: qué entrada le falta marcar a esta persona, o NULL.
CREATE OR REPLACE FUNCTION public.asistencia_entrada_pendiente(p_employee uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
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
  IF NOT public.marca_asistencia_el(p_employee, v_local::date) THEN RETURN NULL; END IF;
  v_dia := coalesce(
    (SELECT c.schedule_data FROM public.schedule_coverage c
      WHERE c.employee_id = p_employee AND c.week_start_date = date_trunc('week', v_local)::date
        AND c.day_of_week = v_dow LIMIT 1),
    (SELECT r.schedule_data -> v_dow::text FROM public.employee_rosters r
      WHERE r.employee_id = p_employee AND r.week_start_date = date_trunc('week', v_local)::date
        AND r.status = 'PUBLISHED' LIMIT 1));
  IF v_dia IS NULL THEN RETURN NULL; END IF;
  v_turno := public.turno_del_dia(v_dia,
    (SELECT to_jsonb(s) FROM public.shifts s
      WHERE s.id::text = coalesce(v_dia ->> 'shiftId', v_dia ->> 'shift_id')));
  IF NOT coalesce((v_turno->>'trabaja')::boolean, false) THEN RETURN NULL; END IF;

  -- Sólo las marcas de HOY: la salida de anoche no dice nada de esta mañana, ni una
  -- entrada de ayer sin salida vale por la de hoy. Ningún turno cruza la medianoche.
  SELECT a.type INTO v_ult FROM public.attendance a
   WHERE a.employee_id = p_employee AND a.timestamp >= (v_local::date)::timestamp AT TIME ZONE 'America/El_Salvador' AND a.timestamp <= now()
   ORDER BY a.timestamp DESC, a.id DESC LIMIT 1;
  IF v_ult IN ('IN', 'IN_LUNCH', 'IN_LACTATION', 'IN_RETURN', 'IN_EXTRA') THEN RETURN NULL; END IF;

  v_msg := CASE
    WHEN v_ult IN ('OUT_LUNCH', 'OUT_LACTATION') THEN 'Estás en tu pausa. Marca tu regreso primero.'
    WHEN v_ult IN ('OUT_BUSINESS', 'OUT_EARLY') THEN 'Marca tu regreso primero.'
    WHEN v_ult IN ('OUT', 'OUT_EXTRA') THEN 'Ya marcaste tu salida. Marca tu entrada para seguir.'
    ELSE 'Marca tu entrada primero.' END;

  RETURN jsonb_build_object('mensaje', v_msg, 'ultima_marca', v_ult, 'turno_inicio', v_turno->>'inicio');
END $function$;

REVOKE ALL ON FUNCTION public.asistencia_entrada_pendiente(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asistencia_entrada_pendiente(uuid) TO service_role;

-- ¿A esta persona se le exige? Por SU sucursal: es su personal el que ya marca bien.
CREATE OR REPLACE FUNCTION public.asistencia_entrada_se_exige(p_employee uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce((SELECT c.estado = 'exigir'
       OR (c.estado = 'avisar' AND e.branch_id = ANY (c.sucursales_que_exigen))
     FROM public.security_config c, public.employees e
    WHERE c.key = 'venta_exige_entrada_marcada' AND e.id = p_employee), false);
$function$;
REVOKE ALL ON FUNCTION public.asistencia_entrada_se_exige(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asistencia_entrada_se_exige(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.asistencia_exigir_entrada(p_employee uuid, p_que text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v jsonb := public.asistencia_entrada_pendiente(p_employee);
BEGIN
  IF v IS NULL THEN RETURN; END IF;
  IF public.asistencia_entrada_se_exige(p_employee) THEN
    RAISE EXCEPTION '%', v->>'mensaje' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity)
  VALUES (p_employee, (SELECT e.name FROM public.employees e WHERE e.id = p_employee),
          'VENTA_SIN_ENTRADA_MARCADA', p_employee::text,
          jsonb_build_object('que', p_que, 'ultima_marca', v->>'ultima_marca', 'turno_inicio', v->>'turno_inicio'),
          'SYSTEM', 'WARNING');
END $function$;

-- Lo que la pantalla de venta le dice a quien la abre: NULL, o el mensaje y si frena.
CREATE OR REPLACE FUNCTION public.mi_recordatorio_de_entrada()
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_yo uuid := public.auth_employee_id(); v jsonb;
BEGIN
  IF v_yo IS NULL OR NOT public.sec_avisa('venta_exige_entrada_marcada') THEN RETURN NULL; END IF;
  v := public.asistencia_entrada_pendiente(v_yo);
  IF v IS NULL THEN RETURN NULL; END IF;
  RETURN json_build_object('mensaje', v->>'mensaje', 'frena', public.asistencia_entrada_se_exige(v_yo));
END $function$;
REVOKE ALL ON FUNCTION public.mi_recordatorio_de_entrada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mi_recordatorio_de_entrada() TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
