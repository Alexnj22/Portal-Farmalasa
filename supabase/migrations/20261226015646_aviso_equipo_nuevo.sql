-- Aviso cuando una cuenta de administración entra desde un equipo nuevo
-- (Integración, 2026-12-25). Sólo avisa: nunca frena una entrada.
--
-- La base anota cada entrada de los cuatro cargos en cuanto nace la sesión. El
-- portal y la app dicen en el primer latido en qué equipo están. Cada 5 minutos
-- se revisa: equipo nunca visto, o que no se identificó → aviso a la persona y
-- a quien vigila la seguridad.
--
-- Manda la fila `dispositivo_conocido` de security_config, que ya existe:
-- «observar» aprende los equipos sin avisar; «avisar» avisa. Se pasa a avisar
-- cuando los cuatro ya entraron con el portal y la app nuevos.
--
-- ORDEN: este SQL va ANTES que la web y la app. Sin él, el latido con equipo
-- falla y las sesiones se cierran solas. La web de hoy sigue funcionando.
SET lock_timeout = '5s';

CREATE TABLE public.equipos_de_administracion (
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  equipo      text NOT NULL,
  descripcion text,
  ultima_at   timestamptz NOT NULL DEFAULT now(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, equipo)
);
CREATE TABLE public.entradas_de_administracion (
  session_id  uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  descripcion text,
  ip          inet,
  equipo      text,
  resultado   text CHECK (resultado IN ('conocido', 'nuevo', 'sin_identificar')),
  avisado     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.entradas_de_administracion IS 'Una fila por sesión de los cargos de administración. Se borra a los 90 días.';
CREATE INDEX entradas_de_administracion_empleado_idx ON public.entradas_de_administracion (employee_id);
CREATE INDEX entradas_de_administracion_pendientes_idx ON public.entradas_de_administracion (created_at) WHERE resultado IS NULL;
ALTER TABLE public.equipos_de_administracion ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entradas_de_administracion ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.equipos_de_administracion, public.entradas_de_administracion FROM anon, authenticated;
GRANT SELECT ON public.equipos_de_administracion, public.entradas_de_administracion TO authenticated;
CREATE POLICY equipos_de_administracion_select ON public.equipos_de_administracion FOR SELECT TO authenticated USING ((SELECT public.auth_has_module_permission('sesiones', 'can_view')));
CREATE POLICY entradas_de_administracion_select ON public.entradas_de_administracion FOR SELECT TO authenticated USING ((SELECT public.auth_has_module_permission('sesiones', 'can_view')));
CREATE POLICY bloqueo_global ON public.equipos_de_administracion AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY bloqueo_global ON public.entradas_de_administracion AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()));

CREATE FUNCTION public.describir_equipo(p_agente text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, extensions AS $f$
  SELECT CASE
    WHEN p_agente ~* 'cfnetwork' THEN 'la app en iPhone'
    WHEN p_agente ~* 'okhttp|dalvik' THEN 'la app en Android'
    WHEN coalesce(p_agente, '') !~* 'mozilla' THEN 'un programa que no se reconoce'
    ELSE (CASE WHEN p_agente ~* 'edg/' THEN 'Edge' WHEN p_agente ~* 'firefox|fxios' THEN 'Firefox'
               WHEN p_agente ~* 'chrome|crios' THEN 'Chrome' WHEN p_agente ~* 'safari' THEN 'Safari' ELSE 'un navegador' END)
      || (CASE WHEN p_agente ~* 'iphone|ipad' THEN ' en iPhone' WHEN p_agente ~* 'android' THEN ' en Android'
               WHEN p_agente ~* 'windows' THEN ' en Windows' WHEN p_agente ~* 'macintosh' THEN ' en Mac'
               WHEN p_agente ~* 'linux|cros' THEN ' en Linux' ELSE '' END)
  END;
$f$;
REVOKE EXECUTE ON FUNCTION public.describir_equipo(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.describir_equipo(text) TO authenticated, service_role;

-- Corre dentro de la entrada: pase lo que pase, la persona entra.
CREATE FUNCTION public.anotar_entrada_de_administracion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v_emp uuid;
BEGIN
  v_emp := public.ficha_de_persona(NEW.user_id);
  IF v_emp IS NOT NULL AND public.empleado_es_de_administracion(v_emp) THEN
    INSERT INTO public.entradas_de_administracion (session_id, employee_id, descripcion, ip)
    VALUES (NEW.id, v_emp, public.describir_equipo(NEW.user_agent), NEW.ip) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'entrada de administración sin anotar: %', SQLERRM;
  RETURN NULL;
END $f$;
REVOKE EXECUTE ON FUNCTION public.anotar_entrada_de_administracion() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER anotar_entrada_de_administracion AFTER INSERT ON auth.sessions
  FOR EACH ROW EXECUTE FUNCTION public.anotar_entrada_de_administracion();

DROP FUNCTION public.touch_session(text);
CREATE OR REPLACE FUNCTION public.touch_session(p_device_class text DEFAULT 'navegador'::text, p_equipo text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_session uuid;
  v_user    uuid;
  v_clase   text;
  v_fila    public.session_activity%ROWTYPE;
  v_hay     boolean;
  v_limite  integer;
BEGIN
  -- El session_id sale del JWT, NUNCA de un parámetro: quien llama no puede
  -- elegir qué sesión está renovando.
  v_session := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_user    := auth.uid();
  IF v_session IS NULL OR v_user IS NULL THEN
    RETURN;
  END IF;

  v_clase := CASE
    WHEN p_device_class = 'app' AND EXISTS (
           SELECT 1 FROM auth.sessions s
            WHERE s.id = v_session
              AND s.user_agent ~* '(iphone|ipad|android|cfnetwork|okhttp|dalvik|expo)')
      THEN 'app'
    ELSE 'navegador'
  END;

  SELECT * INTO v_fila FROM public.session_activity WHERE session_id = v_session;
  v_hay := FOUND;

  IF v_hay THEN
    v_limite := public.session_idle_limit_minutes(v_user, coalesce(v_fila.device_class, 'navegador'));
    -- Una sesión que YA pasó su límite no se revive. El hook la va a rechazar en
    -- la próxima renovación; bumpearla acá la devolvía a la vida, y eso es
    -- exactamente lo que convertía 5 minutos en 20: al volver de una pestaña
    -- oculta el navegador late antes de que nadie compruebe nada.
    IF now() - v_fila.last_seen_at >= make_interval(mins => v_limite) THEN
      RETURN;
    END IF;
    UPDATE public.session_activity SET last_seen_at = now() WHERE session_id = v_session;
  ELSE
    INSERT INTO public.session_activity (session_id, user_id, device_class, last_seen_at)
    VALUES (v_session, v_user, v_clase, now())
    ON CONFLICT (session_id) DO UPDATE SET last_seen_at = now();
    -- device_class NO se actualiza en el conflicto a propósito: se congela en el INSERT.
    -- El equipo lo dice el primer latido, una vez. Sólo hay fila para administración.
    IF p_equipo ~* '^[0-9a-f-]{36}$' THEN
      -- Si la revisión llegó antes que este latido, se revisa otra vez.
      UPDATE public.entradas_de_administracion SET equipo = lower(p_equipo), resultado = NULL WHERE session_id = v_session AND equipo IS NULL;
    END IF;
  END IF;

  -- La última conexión de la persona sólo se mueve cuando el latido valió: si la
  -- sesión ya estaba vencida, la última vez que estuvo REALMENTE adentro es la
  -- anterior, no ésta.
  INSERT INTO public.session_last_seen (user_id, last_seen_at, device_class)
  VALUES (v_user, now(), v_clase)
  ON CONFLICT (user_id) DO UPDATE
    SET last_seen_at = now(),
        device_class = EXCLUDED.device_class;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.touch_session(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touch_session(text, text) TO authenticated, service_role;

CREATE FUNCTION public.revisar_entradas_de_administracion() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE
  v_avisa boolean := coalesce((SELECT estado IN ('avisar', 'exigir') FROM security_config WHERE key = 'dispositivo_conocido'), false);
  r record; v_res text; v_quien text; v_hora text; v_n int := 0;
BEGIN
  DELETE FROM entradas_de_administracion WHERE created_at < now() - interval '90 days';
  -- Cinco minutos de margen: el equipo lo dice el primer latido.
  FOR r IN SELECT * FROM entradas_de_administracion WHERE resultado IS NULL AND created_at < now() - interval '5 minutes'
            ORDER BY created_at LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
    v_res := CASE WHEN r.equipo IS NULL THEN 'sin_identificar'
                  WHEN EXISTS (SELECT 1 FROM equipos_de_administracion q WHERE q.employee_id = r.employee_id AND q.equipo = r.equipo) THEN 'conocido'
                  ELSE 'nuevo' END;
    IF r.equipo IS NOT NULL THEN
      INSERT INTO equipos_de_administracion (employee_id, equipo, descripcion, ultima_at) VALUES (r.employee_id, r.equipo, r.descripcion, r.created_at)
      ON CONFLICT (employee_id, equipo) DO UPDATE SET ultima_at = EXCLUDED.ultima_at, descripcion = EXCLUDED.descripcion;
    END IF;
    IF v_avisa AND v_res <> 'conocido' AND NOT r.avisado THEN
      SELECT nombre_corto_de_empleado(NULL, NULL, e.name) INTO v_quien FROM employees e WHERE e.id = r.employee_id;
      v_hora := hora_12((r.created_at AT TIME ZONE 'America/El_Salvador')::time);
      PERFORM notify_employees(ARRAY[r.employee_id], 'SEGURIDAD_VIGILANCIA', 'Entraste desde un equipo nuevo',
        'Fue a las ' || v_hora || ', con ' || r.descripcion || '. Si no fuiste tú, cambia tu contraseña y avisa a Soporte.',
        NULL, jsonb_build_object('motivo', 'equipo_nuevo', 'employee_id', r.employee_id), true, NULL);
      PERFORM notify_employees(array_remove(seguridad_destinatarios(), r.employee_id), 'SEGURIDAD_VIGILANCIA',
        v_quien || ' entró desde un equipo nuevo',
        'Fue a las ' || v_hora || ', con ' || r.descripcion || '. Si no lo reconoces, revisa sus conexiones.',
        NULL, jsonb_build_object('motivo', 'equipo_nuevo', 'employee_id', r.employee_id), true, NULL);
      v_n := v_n + 1;
    END IF;
    UPDATE entradas_de_administracion SET resultado = v_res, avisado = r.avisado OR (v_avisa AND v_res <> 'conocido') WHERE session_id = r.session_id;
  END LOOP;
  RETURN v_n;
END $f$;
REVOKE EXECUTE ON FUNCTION public.revisar_entradas_de_administracion() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revisar_entradas_de_administracion() TO service_role;
SELECT cron.schedule('avisar-equipo-nuevo-5min', '*/5 * * * *', 'SELECT public.revisar_entradas_de_administracion()');
NOTIFY pgrst, 'reload schema';
