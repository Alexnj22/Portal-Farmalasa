-- App de clientes: códigos por WhatsApp (usuario, 2026-12-25). Cada uno se paga.
-- 1. Al día, hasta 6 por cliente y por número, además de los 3 cada 15 minutos.
--    No hay tope de todos juntos: el total del día sólo avisa.
-- 2. Una misma conexión que pide para muchos números distintos se anota
--    («observar»); con «exigir», se frena sólo ella. La conexión llega como
--    huella y se borra al día siguiente.
-- Los tres números viven en security_config.limite: se cambian sin migración.
-- La función desplegada antes de esto sigue funcionando: el SQL va primero.
SET lock_timeout = '5s';
ALTER TABLE public.security_config ADD COLUMN IF NOT EXISTS limite integer CHECK (limite >= 0);
COMMENT ON COLUMN public.security_config.limite IS 'Un número que se cambia sin migración. Sólo para los controles que llevan uno.';
ALTER TABLE public.app_cliente_codigos_entrada ADD COLUMN IF NOT EXISTS origen text;
COMMENT ON COLUMN public.app_cliente_codigos_entrada.origen IS 'Huella de la conexión desde donde se pidió, nunca la dirección. NULL = no se supo.';
CREATE INDEX IF NOT EXISTS app_cliente_codigos_entrada_origen_idx ON public.app_cliente_codigos_entrada (origen, created_at);

CREATE OR REPLACE FUNCTION public.seguridad_rotulo_control(p_key text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE p_key
    WHEN 'dispositivo_conocido' THEN 'Equipo conocido'
    WHEN 'segundo_humano'       THEN 'Segundo par de ojos'
    WHEN 'lectura_masiva'       THEN 'Lectura masiva'
    WHEN 'techo_exportacion'    THEN 'Tope de descargas'
    WHEN 'clientes_codigo_whatsapp'  THEN 'App de clientes: código al entrar desde un teléfono nuevo'
    WHEN 'clientes_codigo_registro'  THEN 'App de clientes: código al crear la cuenta'
    WHEN 'clientes_codigo_tope_dia'  THEN 'App de clientes: códigos al día por persona'
    WHEN 'clientes_codigo_aviso_dia' THEN 'App de clientes: aviso por el total de códigos del día'
    WHEN 'clientes_codigo_origen'    THEN 'App de clientes: códigos desde una misma conexión'
    ELSE p_key END;
$function$;

CREATE OR REPLACE FUNCTION public.seguridad_aviso_cambio_de_control()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_actor uuid := public.auth_employee_id();
    v_quien text;
    v_key   text := coalesce(NEW.key, OLD.key);
    v_que   text;
BEGIN
    -- Cambiar sólo la nota no mueve ningún freno.
    IF TG_OP = 'UPDATE' AND NEW.estado IS NOT DISTINCT FROM OLD.estado
       AND NEW.limite IS NOT DISTINCT FROM OLD.limite
       AND NEW.key IS NOT DISTINCT FROM OLD.key THEN
        RETURN NEW;
    END IF;

    -- Sin sesión del portal = alguien con acceso directo a la base.
    SELECT public.nombre_corto_de_empleado(NULL, NULL, e.name) INTO v_quien
      FROM public.employees e WHERE e.id = v_actor;
    v_quien := coalesce(v_quien, 'Alguien sin sesión del portal (acceso directo a la base)');

    v_que := CASE
        WHEN TG_OP = 'UPDATE' AND NEW.estado IS NOT DISTINCT FROM OLD.estado AND NEW.key IS NOT DISTINCT FROM OLD.key
                           THEN format('cambió el límite de «%s»: antes %s, ahora %s.',
                                  public.seguridad_rotulo_control(v_key), coalesce(OLD.limite::text, 'ninguno'), coalesce(NEW.limite::text, 'ninguno'))
        WHEN TG_OP = 'UPDATE' THEN format('cambió «%s»: antes %s, ahora %s.',
                                  public.seguridad_rotulo_control(v_key),
                                  public.seguridad_rotulo_estado(OLD.estado),
                                  public.seguridad_rotulo_estado(NEW.estado))
        WHEN TG_OP = 'DELETE' THEN format('borró el control «%s» (estaba: %s). Sin la fila, no bloquea nada.',
                                  public.seguridad_rotulo_control(v_key),
                                  public.seguridad_rotulo_estado(OLD.estado))
        ELSE               format('agregó el control «%s» (%s).',
                                  public.seguridad_rotulo_control(v_key),
                                  public.seguridad_rotulo_estado(NEW.estado))
    END;

    -- `notify_employees` saltea a quien hizo el cambio.
    PERFORM public.notify_employees(
        public.seguridad_destinatarios(),
        'SEGURIDAD_VIGILANCIA',
        'Cambió un control de seguridad',
        v_quien || ' ' || v_que || ' Si no lo esperabas, revísalo hoy.',
        NULL,
        jsonb_build_object('motivo', 'control_cambiado', 'control', v_key, 'operacion', TG_OP,
                           'antes', CASE WHEN TG_OP <> 'INSERT' THEN OLD.estado END,
                           'ahora', CASE WHEN TG_OP <> 'DELETE' THEN NEW.estado END,
                           'limite_antes', CASE WHEN TG_OP <> 'INSERT' THEN OLD.limite END,
                           'limite_ahora', CASE WHEN TG_OP <> 'DELETE' THEN NEW.limite END,
                           'actor', v_actor),
        true,
        NULL
    );
    RETURN coalesce(NEW, OLD);
END;
$function$;

INSERT INTO public.security_config (key, estado, limite, nota) VALUES
  ('clientes_codigo_tope_dia', 'exigir', 6, 'App de clientes: códigos por WhatsApp que puede recibir al día un mismo cliente o un mismo número. Se cambia en limite.'),
  ('clientes_codigo_aviso_dia', 'avisar', 100, 'App de clientes: al llegar a este total de códigos en el día sale un aviso, una vez. No frena a nadie.'),
  ('clientes_codigo_origen', 'observar', 10, 'App de clientes: números distintos para los que una misma conexión puede pedir código en una hora. observar = sólo anota en la bitácora (CODIGO_WHATSAPP_MISMA_CONEXION) y avisa; exigir = además la frena.')
ON CONFLICT (key) DO NOTHING;

DROP FUNCTION public.app_cliente_codigo_crear(uuid, bigint, text, text, text, jsonb, integer);
CREATE OR REPLACE FUNCTION public.app_cliente_codigo_crear(p_id uuid, p_customer bigint, p_telefono text, p_dispositivo text, p_hash text, p_al_verificar jsonb DEFAULT NULL::jsonb, p_tope_del_dia integer DEFAULT NULL::integer, p_origen text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_hoy timestamptz; v_tope integer; v_freno record; v_van integer; v_reg integer; v_clave text; v_dest uuid[];
BEGIN
  IF p_telefono IS NULL OR p_telefono !~ '^\d{8}$' THEN RAISE EXCEPTION 'TELEFONO_INVALIDO'; END IF;
  -- El CHECK de la tabla deja pasar un `al_verificar` vacío: aquí no.
  IF p_customer IS NULL AND NOT coalesce(p_al_verificar ? 'registro', false) THEN RAISE EXCEPTION 'CODIGO_SIN_DUENO'; END IF;
  -- Siempre primero el número y después el cliente: así dos pedidos no se traban.
  PERFORM pg_advisory_xact_lock(hashtextextended('codigo-whatsapp:tel:' || p_telefono, 0));
  IF p_customer IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('codigo-whatsapp:cli:' || p_customer, 0));
  END IF;

  IF p_origen IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('codigo-whatsapp:ori:' || p_origen, 0));
  END IF;
  v_hoy := date_trunc('day', clock_timestamp() AT TIME ZONE 'America/El_Salvador') AT TIME ZONE 'America/El_Salvador';

  -- `clock_timestamp`, no `now()`: con espera en el candado, `now()` es de antes.
  IF p_tope_del_dia IS NOT NULL AND (
       SELECT count(*) FROM app_cliente_codigos_entrada
        WHERE customer_id = p_customer AND al_verificar ->> 'cambio_telefono' IS NOT NULL
          AND created_at >= clock_timestamp() - interval '1 day') >= p_tope_del_dia THEN
    RETURN 'tope_del_dia';
  END IF;
  IF (SELECT count(*) FROM app_cliente_codigos_entrada
       WHERE telefono = p_telefono AND created_at >= clock_timestamp() - interval '15 minutes') >= 3
     OR (SELECT count(*) FROM app_cliente_codigos_entrada
          WHERE customer_id = p_customer AND created_at >= clock_timestamp() - interval '15 minutes') >= 3 THEN
    RETURN 'tope';
  END IF;
  -- Por cliente y por número, al día. Lo que pidieron otros no cuenta. Sin fila, 6.
  v_tope := coalesce((SELECT limite FROM security_config WHERE key = 'clientes_codigo_tope_dia'), 6);
  IF (SELECT count(*) FROM app_cliente_codigos_entrada WHERE telefono = p_telefono AND created_at >= v_hoy) >= v_tope
     OR (SELECT count(*) FROM app_cliente_codigos_entrada WHERE customer_id = p_customer AND created_at >= v_hoy) >= v_tope THEN
    RETURN 'tope_del_dia';
  END IF;

  v_dest := seguridad_destinatarios() || ARRAY(SELECT employee_id FROM errores_destinatarios);
  -- Una misma conexión pidiendo para muchos números DISTINTOS en la última hora.
  -- Sin origen o sin fila no se mira. «observar» sólo anota; «exigir» frena.
  SELECT estado, limite INTO v_freno FROM security_config WHERE key = 'clientes_codigo_origen';
  IF p_origen IS NOT NULL AND v_freno.limite IS NOT NULL THEN
    SELECT count(DISTINCT telefono) INTO v_van FROM app_cliente_codigos_entrada
     WHERE origen = p_origen AND telefono <> p_telefono AND created_at >= clock_timestamp() - interval '1 hour';
    IF v_van >= v_freno.limite THEN
      -- Quién fue, para saber si era un cliente bueno. Ni la conexión ni el número entero.
      INSERT INTO audit_logs (action, target_id, user_name, source, severity, details)
      VALUES ('CODIGO_WHATSAPP_MISMA_CONEXION', p_customer::text, 'App de clientes', 'SYSTEM', 'WARNING',
              jsonb_build_object('frenado', v_freno.estado = 'exigir', 'numeros_distintos', v_van + 1, 'limite', v_freno.limite,
                                 'customer_id', p_customer, 'telefono_termina_en', right(p_telefono, 4), 'registro', p_customer IS NULL));
      v_clave := 'codigo-whatsapp-origen:' || md5(p_origen || v_hoy::text);
      INSERT INTO avisos_emitidos (clave, recipient_id) VALUES (v_clave, NULL) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        BEGIN
          PERFORM notify_employees(v_dest, 'SEGURIDAD_VIGILANCIA', 'Muchos códigos de WhatsApp desde una misma conexión',
            'App de clientes: pidió códigos para ' || (v_van + 1) || ' números distintos en una hora. '
            || CASE WHEN v_freno.estado = 'exigir' THEN 'Quedó frenada por un rato.' ELSE 'Todavía no se frena: sólo se anota.' END,
            NULL, jsonb_build_object('motivo', 'codigo_whatsapp_origen', 'numeros', v_van + 1), true, NULL);
        EXCEPTION WHEN OTHERS THEN RAISE WARNING 'codigo-whatsapp: conexión sin aviso: %', SQLERRM;
        END;
      END IF;
      IF v_freno.estado = 'exigir' THEN RETURN 'tope_origen'; END IF;
    END IF;
  END IF;

  INSERT INTO app_cliente_codigos_entrada (id, customer_id, telefono, dispositivo_id, codigo_hash, vence_at, al_verificar, created_at, origen)
  VALUES (p_id, p_customer, p_telefono, p_dispositivo, p_hash, clock_timestamp() + interval '10 minutes', p_al_verificar, clock_timestamp(), p_origen);

  -- El total del día sólo avisa, una vez: a nadie se le niega un código por él.
  SELECT count(*), count(*) FILTER (WHERE customer_id IS NULL) INTO v_van, v_reg FROM app_cliente_codigos_entrada WHERE created_at >= v_hoy;
  IF v_van >= (SELECT limite FROM security_config WHERE key = 'clientes_codigo_aviso_dia') THEN
    BEGIN
      INSERT INTO avisos_emitidos (clave, recipient_id) VALUES ('codigo-whatsapp-total:' || (v_hoy AT TIME ZONE 'America/El_Salvador')::date, NULL) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        PERFORM notify_employees(v_dest, 'SEGURIDAD_VIGILANCIA', 'Hoy salieron ' || v_van || ' códigos de WhatsApp',
          'App de clientes: ' || v_reg || ' son de cuentas nuevas. Siguen saliendo.',
          NULL, jsonb_build_object('motivo', 'codigo_whatsapp_total', 'van', v_van, 'registro', v_reg), true, NULL);
      END IF;
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'codigo-whatsapp: total sin aviso: %', SQLERRM;
    END;
  END IF;
  RETURN 'ok';
END $function$;
REVOKE EXECUTE ON FUNCTION public.app_cliente_codigo_crear(uuid, bigint, text, text, text, jsonb, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_cliente_codigo_crear(uuid, bigint, text, text, text, jsonb, integer, text) TO service_role;

-- La app ya borra lo de más de un día cada vez que se pide un código; esto, aunque nadie pida.
SELECT cron.schedule('purge-app-cliente-codigos', '58 9 * * *', $c$DELETE FROM public.app_cliente_codigos_entrada WHERE created_at < now() - interval '1 day'$c$);
NOTIFY pgrst, 'reload schema';
