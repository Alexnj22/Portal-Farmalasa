-- «¿Olvidaste tu contraseña?»: topes por persona y respuesta igual para todos
-- (Integración, 2026-12-25).
-- 1. Diez códigos malos al día por persona cierran SÓLO la recuperación por
--    correo de ese día, y avisa. La contraseña de siempre sigue entrando, y
--    quien la pida recibe ayuda de Talento Humano, como quien no tiene correo.
-- 2. Los pedidos se cuentan por usuario y conexión: los que hace un extraño no
--    gastan los de la persona. Más de 20 correos al día para alguien pasan a ayuda.
-- 3. Un usuario que no existe deja la misma fila y se cuenta igual.
-- La función desplegada antes de esto sigue sirviendo: el SQL va primero.
SET lock_timeout = '5s';
ALTER TABLE public.recuperaciones_de_clave ALTER COLUMN employee_id DROP NOT NULL;
ALTER TABLE public.recuperaciones_de_clave ADD COLUMN IF NOT EXISTS usuario text;
ALTER TABLE public.recuperaciones_de_clave ADD COLUMN IF NOT EXISTS malos smallint NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.recuperaciones_de_clave.usuario IS 'Lo que se escribió. Con employee_id NULL, ese usuario no existe o no está activo.';
COMMENT ON COLUMN public.recuperaciones_de_clave.malos IS 'Códigos equivocados contra esta fila.';
CREATE INDEX IF NOT EXISTS recuperaciones_de_clave_usuario_idx ON public.recuperaciones_de_clave (usuario, ip, created_at);

-- Qué hacer con un pedido: 'correo' (mandar el código), 'aviso' (avisar a quien
-- restablece), 'nada' (no existe) o 'espera'. Quien llama contesta lo mismo en
-- los tres primeros.
CREATE FUNCTION public.recuperar_clave_pedir(p_usuario text, p_conexion text, p_reto uuid, p_hash text, p_minutos integer, p_hay_correo boolean) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE
  v_usuario text := left(lower(btrim(coalesce(p_usuario, ''))), 64);
  v_hoy timestamptz := date_trunc('day', clock_timestamp() AT TIME ZONE 'America/El_Salvador') AT TIME ZONE 'America/El_Salvador';
  e record; v_que text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('recuperar:' || v_usuario, 0));
  DELETE FROM recuperaciones_de_clave WHERE created_at < now() - interval '30 days';
  IF (SELECT count(*) FROM recuperaciones_de_clave WHERE usuario = v_usuario AND ip = p_conexion AND created_at > clock_timestamp() - interval '15 minutes') >= 3 THEN
    RETURN json_build_object('que', 'espera');
  END IF;
  SELECT id, name, btrim(coalesce(email, '')) AS correo INTO e FROM employees WHERE username = v_usuario AND status = 'ACTIVO' LIMIT 1;
  v_que := CASE
    WHEN e.id IS NULL THEN 'nada'
    WHEN NOT p_hay_correo OR e.correo !~* '^[^\s@]+@[^\s@]+\.[a-z]{2,}$' OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = e.id) THEN 'aviso'
    WHEN (SELECT coalesce(sum(malos), 0) FROM recuperaciones_de_clave WHERE employee_id = e.id AND created_at >= v_hoy) >= 10 THEN 'aviso'
    WHEN (SELECT count(*) FROM recuperaciones_de_clave WHERE employee_id = e.id AND canal = 'correo' AND created_at >= v_hoy) >= 20 THEN 'aviso'
    ELSE 'correo' END;
  INSERT INTO recuperaciones_de_clave (id, employee_id, usuario, canal, codigo_hash, vence_at, ip, created_at)
  VALUES (p_reto, e.id, v_usuario, CASE WHEN v_que = 'correo' THEN 'correo' ELSE 'aviso' END, p_hash,
          clock_timestamp() + make_interval(mins => p_minutos), p_conexion, clock_timestamp());
  RETURN json_build_object('que', v_que, 'employee_id', e.id, 'nombre', e.name, 'correo', CASE WHEN v_que = 'correo' THEN e.correo END);
END $f$;

-- Un intento con el código. El intento se cuenta aunque el código sea bueno.
CREATE FUNCTION public.recuperar_clave_intento(p_reto uuid, p_hash text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE
  v_hoy timestamptz := date_trunc('day', clock_timestamp() AT TIME ZONE 'America/El_Salvador') AT TIME ZONE 'America/El_Salvador';
  r recuperaciones_de_clave; v_emp uuid; v_malos int := 0; v_nombre text;
BEGIN
  SELECT employee_id INTO v_emp FROM recuperaciones_de_clave WHERE id = p_reto;
  IF v_emp IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('recuperar-emp:' || v_emp, 0)); END IF;
  SELECT * INTO r FROM recuperaciones_de_clave WHERE id = p_reto FOR UPDATE;
  IF v_emp IS NOT NULL THEN
    SELECT coalesce(sum(malos), 0) INTO v_malos FROM recuperaciones_de_clave WHERE employee_id = v_emp AND created_at >= v_hoy;
  END IF;
  IF r.id IS NULL OR r.codigo_hash IS NULL OR r.usada_at IS NOT NULL OR r.vence_at < clock_timestamp() OR r.intentos >= 5 OR v_malos >= 10 THEN
    RETURN json_build_object('r', 'vencido');
  END IF;
  UPDATE recuperaciones_de_clave SET intentos = intentos + 1 WHERE id = p_reto;
  SELECT name INTO v_nombre FROM employees WHERE id = v_emp AND status = 'ACTIVO';
  -- Sólo abre un código que de verdad salió por correo.
  IF r.canal = 'correo' AND v_nombre IS NOT NULL AND r.codigo_hash = p_hash THEN
    RETURN json_build_object('r', 'ok', 'employee_id', v_emp, 'nombre', v_nombre);
  END IF;
  UPDATE recuperaciones_de_clave SET malos = malos + 1 WHERE id = p_reto;
  IF v_nombre IS NOT NULL AND v_malos + 1 >= 10 THEN
    BEGIN
      INSERT INTO avisos_emitidos (clave, recipient_id) VALUES ('recuperar-clave-malos:' || v_emp || ':' || (v_hoy AT TIME ZONE 'America/El_Salvador')::date, NULL) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        PERFORM notify_employees(ARRAY[v_emp], 'SEGURIDAD_VIGILANCIA', 'Alguien intentó cambiar tu contraseña',
          'Hoy hubo 10 códigos equivocados. Tu contraseña no cambió y sigue sirviendo. Si no fuiste tú, avisa a Soporte.',
          NULL, jsonb_build_object('motivo', 'recuperar_clave_malos', 'employee_id', v_emp), true, NULL);
        PERFORM notify_employees(array_remove(seguridad_destinatarios(), v_emp), 'SEGURIDAD_VIGILANCIA', 'Muchos códigos equivocados para cambiar una contraseña',
          'Fue con la cuenta de ' || nombre_corto_de_empleado(NULL, NULL, v_nombre) || '. Por hoy se cerró su recuperación por correo. Su contraseña sigue sirviendo.',
          NULL, jsonb_build_object('motivo', 'recuperar_clave_malos', 'employee_id', v_emp), true, NULL);
      END IF;
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'recuperar-clave: sin aviso: %', SQLERRM;
    END;
  END IF;
  RETURN CASE WHEN r.intentos + 1 >= 5 OR v_malos + 1 >= 10 THEN json_build_object('r', 'vencido') ELSE json_build_object('r', 'no', 'quedan', 4 - r.intentos) END;
END $f$;
REVOKE EXECUTE ON FUNCTION public.recuperar_clave_pedir(text, text, uuid, text, integer, boolean), public.recuperar_clave_intento(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recuperar_clave_pedir(text, text, uuid, text, integer, boolean), public.recuperar_clave_intento(uuid, text) TO service_role;
-- El tope de toda la red es de la entrada: lo de recuperar no suma ahí.
CREATE OR REPLACE FUNCTION public.login_intento_reservar(p_ip text, p_tope_red boolean DEFAULT false)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ip  text := coalesce(nullif(p_ip, ''), 'unknown');
  v_n   int;
  v_red int;
  v_id  bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('login_rl:' || v_ip, 0));

  SELECT count(*) INTO v_n FROM public.login_rate_limit
   WHERE client_ip = v_ip AND created_at > now() - interval '10 minutes';
  IF v_n >= 15 THEN RETURN NULL; END IF;

  IF p_tope_red THEN
    SELECT count(*) INTO v_red FROM public.login_rate_limit
     WHERE created_at > now() - interval '10 minutes' AND client_ip NOT LIKE 'recuperar:%';
    IF v_red >= 300 THEN RETURN NULL; END IF;
  END IF;

  INSERT INTO public.login_rate_limit (client_ip) VALUES (v_ip) RETURNING id INTO v_id;
  RETURN v_id;
END $function$;
NOTIFY pgrst, 'reload schema';
