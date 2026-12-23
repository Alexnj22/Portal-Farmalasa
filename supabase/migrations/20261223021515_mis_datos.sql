-- «Mis datos» de la app de clientes: teléfono, fecha de nacimiento y datos de
-- contribuyente. Los cambia el propio cliente con su sesión completa; todo
-- queda en `customers_changelog` a nombre de «App de clientes», con el valor
-- anterior, y de ahí viaja a la caja como cualquier edición del portal.
-- Después de: compra_sin_cuenta, registro_completo.
SET lock_timeout = '5s';

-- ── Lo que se intentó, para poner un tope ──────────────────────────────────
CREATE TABLE public.app_cliente_datos_intentos (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  sesion_id   uuid,
  dato        text NOT NULL CHECK (dato IN ('telefono', 'nacimiento', 'contribuyente')),
  resultado   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.app_cliente_datos_intentos IS
  'Intentos de cambiar datos desde la app de clientes. Sólo sirve para el tope por hora; se borra a los 30 días. No guarda los datos escritos.';
CREATE INDEX app_cliente_datos_intentos_idx ON public.app_cliente_datos_intentos (customer_id, dato, created_at DESC);
CREATE INDEX app_cliente_datos_intentos_purga_idx ON public.app_cliente_datos_intentos (created_at);
ALTER TABLE public.app_cliente_datos_intentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_cliente_datos_intentos FROM anon, authenticated;
GRANT SELECT ON public.app_cliente_datos_intentos TO authenticated;
GRANT ALL ON public.app_cliente_datos_intentos TO service_role;
CREATE POLICY app_cliente_datos_intentos_select ON public.app_cliente_datos_intentos FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('clientes', 'can_view')));
CREATE POLICY bloqueo_global ON public.app_cliente_datos_intentos AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));

-- ── El contribuyente que no es la persona de la ficha ──────────────────────
-- La empresa de alguien no es esa persona: ponerle su NRC a la ficha haría que
-- la caja facture con el nombre de uno y el registro de otro.
CREATE TABLE public.app_cliente_contribuyente (
  customer_id  bigint PRIMARY KEY REFERENCES public.customers(id) ON DELETE CASCADE,
  nombre       text NOT NULL,
  nit          text NOT NULL,
  nrc          text NOT NULL,
  giro         text NOT NULL,
  direccion    text NOT NULL,
  departamento text,
  municipio    text,
  distrito     text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.app_cliente_contribuyente IS
  'Datos para crédito fiscal que el cliente guardó en la app a nombre de OTRO contribuyente (su empresa). Si el contribuyente es la misma persona, los datos van en customers.';
ALTER TABLE public.app_cliente_contribuyente ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_cliente_contribuyente FROM anon, authenticated;
GRANT SELECT ON public.app_cliente_contribuyente TO authenticated;
GRANT ALL ON public.app_cliente_contribuyente TO service_role;
CREATE POLICY app_cliente_contribuyente_select ON public.app_cliente_contribuyente FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('clientes', 'can_view')));
CREATE POLICY bloqueo_global ON public.app_cliente_contribuyente AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));

-- Al fusionar una ficha pasa a la principal, si ella no tiene uno. Al anonimizar
-- se borra: `datos_anonimizar_cliente` ya guardó la copia; esto es la red.
CREATE FUNCTION public.app_cliente_contribuyente_seguir()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.anonimizada_at IS NULL AND NEW.fusionada_en_id IS NOT NULL THEN
    INSERT INTO public.app_cliente_contribuyente
      (customer_id, nombre, nit, nrc, giro, direccion, departamento, municipio, distrito, created_at)
    SELECT NEW.fusionada_en_id, k.nombre, k.nit, k.nrc, k.giro, k.direccion, k.departamento, k.municipio, k.distrito, k.created_at
      FROM public.app_cliente_contribuyente k WHERE k.customer_id = NEW.id
    ON CONFLICT (customer_id) DO NOTHING;
  END IF;
  DELETE FROM public.app_cliente_contribuyente WHERE customer_id = NEW.id;
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_cliente_contribuyente_seguir() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER customers_contribuyente_de_la_app
  AFTER UPDATE OF anonimizada_at, fusionada_en_id ON public.customers
  FOR EACH ROW
  WHEN ((NEW.anonimizada_at IS NOT NULL AND OLD.anonimizada_at IS NULL)
     OR (NEW.fusionada_en_id IS NOT NULL AND OLD.fusionada_en_id IS NULL))
  EXECUTE FUNCTION public.app_cliente_contribuyente_seguir();

-- ── La puerta de las tres ──────────────────────────────────────────────────
-- Deja la ficha tomada, comprueba que la sesión sea completa y de esa ficha, y
-- cuenta el intento. Devuelve null si puede seguir. Va aparte para que ninguna
-- de las tres la escriba distinto.
CREATE FUNCTION public.app_datos_puerta(p_customer bigint, p_sesion uuid, p_dato text, p_tope integer)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c public.customers%ROWTYPE;
  v_n integer;
BEGIN
  -- La ficha se toma ANTES de contar: dos intentos a la vez van en fila.
  SELECT * INTO c FROM public.customers WHERE id = p_customer FOR UPDATE;
  IF NOT FOUND OR c.anonimizada_at IS NOT NULL OR c.deshabilitada_at IS NOT NULL
     OR public.es_cliente_mostrador(c.name, c.erp_id) THEN
    RETURN json_build_object('ok', false, 'motivo', 'sin_ficha');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.app_cliente_sesiones s
                  WHERE s.id = p_sesion AND s.customer_id = p_customer
                    AND s.alcance = 'completo' AND s.revocada_at IS NULL) THEN
    RETURN json_build_object('ok', false, 'motivo', 'sin_sesion');
  END IF;
  -- Sin «DUI visto» todavía no prueba quién es.
  IF public.cliente_por_confirmar(p_customer) THEN
    RETURN json_build_object('ok', false, 'motivo', 'dui_por_confirmar');
  END IF;
  SELECT count(*) INTO v_n FROM public.app_cliente_datos_intentos i
   WHERE i.customer_id = p_customer AND i.dato = p_dato AND i.created_at > now() - interval '1 hour';
  IF v_n >= p_tope THEN RETURN json_build_object('ok', false, 'motivo', 'muchos_intentos'); END IF;
  DELETE FROM public.app_cliente_datos_intentos WHERE created_at < now() - interval '30 days';
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_datos_puerta(bigint, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_datos_puerta(bigint, uuid, text, integer) TO service_role;

-- ── Desde cuándo puede volver a cambiar cada dato (null = ya) ──────────────
-- Se cuenta en el historial, que no se borra.
CREATE FUNCTION public.app_datos_desde(p_customer bigint, p_dato text)
 RETURNS timestamptz
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r record;
  v_ini timestamptz;       -- desde cuándo corren las 24 horas para corregir
  v_cuenta timestamptz;    -- la última corrección que gastó la del año
  v_h timestamptz[];
BEGIN
  IF p_dato = 'nacimiento' THEN
    -- Libre durante 24 horas desde que la guarda; después, una vez al año.
    -- Ponerla donde no había no gasta la del año.
    FOR r IN SELECT g.changed_at, g.valor_anterior FROM public.customers_changelog g
              WHERE g.customer_id = p_customer AND g.campo = 'fecha_nacimiento' AND g.changed_by_nombre = 'App de clientes'
              ORDER BY g.changed_at, g.id LOOP
      IF v_ini IS NULL OR r.changed_at > v_ini + interval '24 hours' THEN
        v_ini := r.changed_at;
        IF r.valor_anterior IS NOT NULL THEN v_cuenta := r.changed_at; END IF;
      END IF;
    END LOOP;
    IF v_cuenta IS NULL OR now() <= v_ini + interval '24 hours' OR now() >= v_cuenta + interval '365 days' THEN RETURN NULL; END IF;
    RETURN v_cuenta + interval '365 days';
  ELSIF p_dato = 'telefono' THEN
    -- Uno cada 24 horas y tres en 30 días.
    SELECT array_agg(g.changed_at ORDER BY g.changed_at DESC) INTO v_h FROM public.customers_changelog g
     WHERE g.customer_id = p_customer AND g.campo = 'phone' AND g.changed_by_nombre = 'App de clientes'
       AND g.changed_at > now() - interval '30 days';
    IF v_h[3] IS NOT NULL THEN RETURN greatest(v_h[3] + interval '30 days', v_h[1] + interval '24 hours'); END IF;
    IF v_h[1] > now() - interval '24 hours' THEN RETURN v_h[1] + interval '24 hours'; END IF;
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'DATO_INVALIDO';
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_datos_desde(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_datos_desde(bigint, text) TO service_role;

-- ── Fecha de nacimiento ────────────────────────────────────────────────────
CREATE FUNCTION public.app_datos_nacimiento(p_customer bigint, p_sesion uuid, p_fecha date)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_no json;
  v_antes date;
  v_desde timestamptz;
BEGIN
  v_no := public.app_datos_puerta(p_customer, p_sesion, 'nacimiento', 10);
  IF v_no IS NOT NULL THEN RETURN v_no; END IF;
  IF p_fecha IS NULL OR p_fecha > (now() AT TIME ZONE 'America/El_Salvador')::date OR p_fecha < DATE '1900-01-01' THEN
    INSERT INTO public.app_cliente_datos_intentos (customer_id, sesion_id, dato, resultado) VALUES (p_customer, p_sesion, 'nacimiento', 'datos');
    RETURN json_build_object('ok', false, 'motivo', 'datos');
  END IF;
  SELECT fecha_nacimiento INTO v_antes FROM public.customers WHERE id = p_customer;
  IF v_antes = p_fecha THEN RETURN json_build_object('ok', true, 'cambios', 0); END IF;
  IF v_antes IS NOT NULL THEN
    v_desde := public.app_datos_desde(p_customer, 'nacimiento');
    IF v_desde IS NOT NULL THEN RETURN json_build_object('ok', false, 'motivo', 'limite', 'desde', v_desde); END IF;
  END IF;
  UPDATE public.customers SET fecha_nacimiento = p_fecha, updated_at = now() WHERE id = p_customer;
  INSERT INTO public.customers_changelog (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
  VALUES (p_customer, 'fecha_nacimiento', v_antes::text, p_fecha::text, NULL, 'App de clientes');
  INSERT INTO public.app_cliente_datos_intentos (customer_id, sesion_id, dato, resultado) VALUES (p_customer, p_sesion, 'nacimiento', 'guardado');
  RETURN json_build_object('ok', true, 'cambios', 1);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_datos_nacimiento(bigint, uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_datos_nacimiento(bigint, uuid, date) TO service_role;

-- ── Datos para crédito fiscal ──────────────────────────────────────────────
-- `p` llega ya limpio de `validarFiscales`, y la ubicación con los nombres que
-- guarda la ficha.
CREATE FUNCTION public.app_datos_contribuyente(p_customer bigint, p_sesion uuid, p jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_no   json;
  c      public.customers%ROWTYPE;
  v_nit  text := regexp_replace(coalesce(p ->> 'nit', ''), '\D', '', 'g');
  v_nrc  text := ltrim(regexp_replace(coalesce(p ->> 'nrc', ''), '\D', '', 'g'), '0');
  v_dui  text;
  v_suyo boolean;
  v_geo  boolean := nullif(p ->> 'distrito', '') IS NOT NULL;
  v_motivo text;
  v_old  jsonb;
  v_new  jsonb;
  v_n    integer;
BEGIN
  v_no := public.app_datos_puerta(p_customer, p_sesion, 'contribuyente', 10);
  IF v_no IS NOT NULL THEN RETURN v_no; END IF;
  SELECT * INTO c FROM public.customers WHERE id = p_customer;
  v_dui := regexp_replace(coalesce(c.dui, ''), '\D', '', 'g');

  -- ¿Es la misma persona de la ficha? Por el nombre, o porque el NIT es el suyo.
  v_suyo := public.busqueda_base(p ->> 'nombre', false) = public.busqueda_base(c.name, false)
         OR (v_nit <> '' AND v_nit IN (v_dui, regexp_replace(coalesce(c.nit, ''), '\D', '', 'g')));

  v_motivo := CASE
    WHEN v_nit = '' OR v_nrc = '' OR nullif(btrim(p ->> 'nombre'), '') IS NULL OR nullif(btrim(p ->> 'direccion'), '') IS NULL THEN 'datos'
    WHEN NOT public.es_nit_valido(v_nit) THEN 'nit'
    -- Con 9 dígitos el NIT ES un DUI: si la ficha tiene uno, tiene que ser ése.
    WHEN length(v_nit) = 9 AND v_suyo AND v_dui <> '' AND v_dui <> v_nit THEN 'nit_no_es_tu_dui'
    WHEN nullif(btrim(p ->> 'giro'), '') IS NULL OR NOT public.giro_valido(p ->> 'giro') THEN 'giro'
    -- La ubicación que falta tiene que ser la SUYA: la de la ficha si es la misma
    -- persona; si es otro contribuyente, la que él ya tenía guardada.
    WHEN NOT v_geo AND nullif(btrim(CASE WHEN v_suyo THEN c.distrito
           ELSE (SELECT k.distrito FROM public.app_cliente_contribuyente k WHERE k.customer_id = p_customer) END), '') IS NULL THEN 'distrito'
    -- Sólo si se escribiría en su ficha. A nombre de otro va aparte: no choca con
    -- nadie, y no se dice si ese contribuyente ya es cliente.
    WHEN v_suyo AND EXISTS (SELECT 1 FROM public.customers x
                  WHERE x.id <> p_customer AND x.fusionada_en_id IS NULL AND x.anonimizada_at IS NULL
                    AND (v_nit IN (regexp_replace(coalesce(x.nit, ''), '\D', '', 'g'), regexp_replace(coalesce(x.dui, ''), '\D', '', 'g'))
                         OR v_nrc = ltrim(regexp_replace(coalesce(x.nrc, ''), '\D', '', 'g'), '0'))) THEN 'en_otra_cuenta'
  END;
  IF v_motivo IS NOT NULL THEN
    INSERT INTO public.app_cliente_datos_intentos (customer_id, sesion_id, dato, resultado) VALUES (p_customer, p_sesion, 'contribuyente', v_motivo);
    RETURN json_build_object('ok', false, 'motivo', v_motivo);
  END IF;

  IF NOT v_suyo THEN
    SELECT to_jsonb(k) INTO v_old FROM public.app_cliente_contribuyente k WHERE k.customer_id = p_customer;
    INSERT INTO public.app_cliente_contribuyente AS k
      (customer_id, nombre, nit, nrc, giro, direccion, departamento, municipio, distrito)
    VALUES (p_customer, upper(btrim(p ->> 'nombre')), p ->> 'nit', p ->> 'nrc', p ->> 'giro', p ->> 'direccion',
            CASE WHEN v_geo THEN p ->> 'departamento' END, CASE WHEN v_geo THEN p ->> 'municipio' END, CASE WHEN v_geo THEN p ->> 'distrito' END)
    ON CONFLICT (customer_id) DO UPDATE SET
      nombre = EXCLUDED.nombre, nit = EXCLUDED.nit, nrc = EXCLUDED.nrc, giro = EXCLUDED.giro, direccion = EXCLUDED.direccion,
      departamento = coalesce(EXCLUDED.departamento, k.departamento), municipio = coalesce(EXCLUDED.municipio, k.municipio),
      distrito = coalesce(EXCLUDED.distrito, k.distrito), updated_at = now();
    INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details)
    VALUES (NULL, 'App de clientes', 'app_datos_contribuyente', p_customer::text,
            -- Sólo QUÉ cambió. Los valores no: esto lo lee quien audita, y al
            -- anonimizar o borrar la cuenta no se limpia.
            jsonb_build_object('customer_id', p_customer, 'nuevo', v_old IS NULL,
              'campos', (SELECT coalesce(jsonb_agg(f ORDER BY f), '[]'::jsonb)
                           FROM public.app_cliente_contribuyente k,
                                unnest(ARRAY['nombre', 'nit', 'nrc', 'giro', 'direccion', 'departamento', 'municipio', 'distrito']) f
                          WHERE k.customer_id = p_customer AND (to_jsonb(k) ->> f) IS DISTINCT FROM (v_old ->> f))));
  ELSE
    v_old := to_jsonb(c);
    v_new := v_old || jsonb_build_object('nit', p ->> 'nit', 'nrc', p ->> 'nrc', 'giro', p ->> 'giro', 'direccion', p ->> 'direccion',
      'categoria', CASE WHEN coalesce(c.categoria, 'Consumidor') = 'Consumidor' THEN 'Contribuyente' ELSE c.categoria END);
    IF v_geo THEN
      v_new := v_new || jsonb_build_object('departamento', p ->> 'departamento', 'municipio', p ->> 'municipio', 'distrito', p ->> 'distrito');
    END IF;
    BEGIN
      UPDATE public.customers SET nit = v_new ->> 'nit', nrc = v_new ->> 'nrc', giro = v_new ->> 'giro', direccion = v_new ->> 'direccion',
             categoria = v_new ->> 'categoria', departamento = v_new ->> 'departamento', municipio = v_new ->> 'municipio',
             distrito = v_new ->> 'distrito', updated_at = now()
       WHERE id = p_customer;
    EXCEPTION WHEN unique_violation THEN
      -- `customers_nit_idx`: otra ficha (una deshabilitada) lo tiene escrito igual.
      INSERT INTO public.app_cliente_datos_intentos (customer_id, sesion_id, dato, resultado) VALUES (p_customer, p_sesion, 'contribuyente', 'en_otra_cuenta');
      RETURN json_build_object('ok', false, 'motivo', 'en_otra_cuenta');
    END;
    INSERT INTO public.customers_changelog (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
    SELECT p_customer, f, v_old ->> f, v_new ->> f, NULL, 'App de clientes'
      FROM unnest(ARRAY['nit', 'nrc', 'giro', 'direccion', 'categoria', 'departamento', 'municipio', 'distrito']) f
     WHERE (v_old ->> f) IS DISTINCT FROM (v_new ->> f);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    -- Ahora manda la ficha.
    DELETE FROM public.app_cliente_contribuyente WHERE customer_id = p_customer;
  END IF;
  INSERT INTO public.app_cliente_datos_intentos (customer_id, sesion_id, dato, resultado) VALUES (p_customer, p_sesion, 'contribuyente', 'guardado');
  RETURN json_build_object('ok', true, 'en_ficha', v_suyo, 'cambios', coalesce(v_n, 1));
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_datos_contribuyente(bigint, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_datos_contribuyente(bigint, uuid, jsonb) TO service_role;

-- ── Teléfono: con él se entra ──────────────────────────────────────────────
-- `p_solo_revisar`: hace todas las comprobaciones y no guarda nada. Se usa
-- antes de mandar un código al número nuevo.
-- Devuelve los destinos de aviso de las sesiones que cerró, para avisarles.
CREATE FUNCTION public.app_datos_telefono(p_customer bigint, p_sesion uuid, p_telefono text, p_dispositivo text DEFAULT NULL, p_solo_revisar boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_no     json;
  c        public.customers%ROWTYPE;
  v_tel    text := right(regexp_replace(coalesce(p_telefono, ''), '\D', '', 'g'), 8);
  v_viejo  text;
  v_nuevo  text;
  v_seg2   boolean;
  v_desde  timestamptz;
  v_doc    text;
  v_motivo text;
  v_entra  bigint;
  v_avisar json;
  v_cerradas integer;
BEGIN
  v_no := public.app_datos_puerta(p_customer, p_sesion, 'telefono', 5);
  IF v_no IS NOT NULL THEN RETURN v_no; END IF;
  SELECT * INTO c FROM public.customers WHERE id = p_customer;
  v_viejo := right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 8);
  v_seg2  := v_viejo <> '' AND right(regexp_replace(coalesce(c.telefono2, ''), '\D', '', 'g'), 8) = v_viejo;
  v_nuevo := left(v_tel, 4) || '-' || right(v_tel, 4);
  v_doc   := coalesce(nullif(regexp_replace(coalesce(c.dui, ''), '\D', '', 'g'), ''), nullif(regexp_replace(coalesce(c.nit, ''), '\D', '', 'g'), ''));
  v_desde := public.app_datos_desde(p_customer, 'telefono');

  v_motivo := CASE
    WHEN v_tel !~ '^[267][0-9]{7}$' THEN 'datos'
    WHEN v_tel = v_viejo THEN 'mismo_numero'
    WHEN v_desde IS NOT NULL THEN 'limite'
    -- Sin documento en la ficha, el teléfono nuevo no abriría nada.
    WHEN v_doc IS NULL THEN 'sin_documento'
    -- De una sucursal o de muchas fichas: no identifica a nadie.
    WHEN NOT public.telefono_identifica(v_tel) THEN 'numero_no_sirve'
  END;
  IF v_motivo IS NULL THEN
    BEGIN
      UPDATE public.customers SET phone = v_nuevo, telefono2 = CASE WHEN v_seg2 THEN NULL ELSE telefono2 END, updated_at = now()
       WHERE id = p_customer;
      -- La prueba de verdad: con su documento y el número nuevo entra ESTA
      -- ficha y ninguna otra. Si no, se deshace.
      SELECT x.id INTO v_entra FROM public.puntos_cliente_por_documento(v_doc, v_tel) x;
      IF v_entra IS DISTINCT FROM p_customer THEN RAISE EXCEPTION 'NO_ENTRA' USING ERRCODE = 'P0001'; END IF;
      IF p_solo_revisar THEN RAISE EXCEPTION 'REVISADO' USING ERRCODE = 'P0001'; END IF;
    EXCEPTION WHEN raise_exception THEN
      v_motivo := CASE SQLERRM WHEN 'REVISADO' THEN 'revisado' WHEN 'NO_ENTRA' THEN 'numero_no_sirve' END;
      IF v_motivo IS NULL THEN RAISE; END IF;
    END;
  END IF;
  -- La revisión previa no cuenta: el intento es el que sigue.
  IF v_motivo = 'revisado' THEN RETURN json_build_object('ok', true, 'revisado', true); END IF;
  INSERT INTO public.app_cliente_datos_intentos (customer_id, sesion_id, dato, resultado)
  VALUES (p_customer, p_sesion, 'telefono', coalesce(v_motivo, 'guardado'));
  IF v_motivo IS NOT NULL THEN RETURN json_build_object('ok', false, 'motivo', v_motivo, 'desde', v_desde); END IF;

  INSERT INTO public.customers_changelog (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
  VALUES (p_customer, 'phone', c.phone, v_nuevo, NULL, 'App de clientes');
  IF v_seg2 THEN
    INSERT INTO public.customers_changelog (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
    VALUES (p_customer, 'telefono2', c.telefono2, NULL, NULL, 'App de clientes');
  END IF;

  -- Las demás sesiones: se guarda a quién avisar y se cierran.
  SELECT coalesce(json_agg(json_build_object('push_token', s.push_token, 'plataforma', s.plataforma, 'avisos_formato', s.avisos_formato)), '[]'::json)
    INTO v_avisar
    FROM public.app_cliente_sesiones s
   WHERE s.customer_id = p_customer AND s.id <> p_sesion AND s.revocada_at IS NULL
     AND s.acepta_avisos AND s.push_token IS NOT NULL;
  UPDATE public.app_cliente_sesiones s
     SET revocada_at = now(), push_token = NULL, revocada_motivo = 'telefono_cambiado'
   WHERE s.id <> p_sesion AND s.revocada_at IS NULL
     AND (s.customer_id = p_customer OR (s.customer_id IS NULL AND s.preregistro_id IN (
            SELECT r.id FROM public.app_cliente_preregistros r WHERE r.customer_id = p_customer)));
  GET DIAGNOSTICS v_cerradas = ROW_COUNT;
  -- Un aparato conocido o un código pedido con el número anterior ya no valen.
  DELETE FROM public.app_cliente_dispositivos d WHERE d.customer_id = p_customer AND d.dispositivo_id IS DISTINCT FROM p_dispositivo;
  UPDATE public.app_cliente_codigos_entrada k SET usado_at = now() WHERE k.customer_id = p_customer AND k.usado_at IS NULL;
  RETURN json_build_object('ok', true, 'cerradas', v_cerradas, 'avisar', v_avisar);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_datos_telefono(bigint, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_datos_telefono(bigint, uuid, text, text, boolean) TO service_role;

-- ── El catálogo de actividades, para elegir el giro ────────────────────────
CREATE FUNCTION public.app_datos_giros(p_texto text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_q jsonb := public.busqueda_palabras(left(coalesce(p_texto, ''), 80));
BEGIN
  IF length(btrim(coalesce(p_texto, ''))) < 2 THEN RETURN '[]'::json; END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object('codigo', x.codigo, 'nombre', x.descripcion)), '[]'::json)
            FROM (SELECT a.codigo, a.descripcion FROM public.actividades_economicas a
                   WHERE a.codigo = btrim(p_texto) OR public.busqueda_coincide(v_q, public.busqueda_base(a.descripcion, false))
                   ORDER BY length(a.descripcion), a.codigo LIMIT 20) x);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_datos_giros(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_datos_giros(text) TO service_role;

-- ── El regalo de cumpleaños: 300 días desde el anterior ────────────────────
-- Uno por año calendario no bastaba: cambiando la fecha se cobraba uno en
-- diciembre y otro en enero. Quien no la cambia siempre tiene 365.
CREATE OR REPLACE FUNCTION public.puntos_dar_cumpleanos(p_dia date DEFAULT NULL::date, p_simular boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_dia date := coalesce(p_dia, (now() AT TIME ZONE 'America/El_Salvador')::date);
  v_pts integer;
  v_bisiesto boolean;
  v_may boolean;
  v_niveles boolean;
  v_rango text;
  r record; v_n integer := 0; v_total bigint := 0; v_n_may integer := 0;
  v_mios integer;
BEGIN
  IF public.puntos_fuente() <> 'portal' THEN
    RETURN json_build_object('dia', v_dia, 'omitido', 'el programa todavía no funciona en el portal');
  END IF;
  SELECT puntos_cumpleanos INTO v_pts FROM public.puntos_config WHERE id;
  -- Reglamento v2 (2026-10-24): rige por FECHA, `reglas_v2_desde()`.
  v_niveles := v_dia >= public.reglas_v2_desde();
  v_may     := v_niveles;
  v_pts := coalesce((SELECT n.puntos_cumpleanos FROM public.puntos_niveles n ORDER BY n.orden LIMIT 1), v_pts, 0);
  v_bisiesto := (date_part('year', v_dia)::int % 4 = 0 AND date_part('year', v_dia)::int % 100 <> 0)
                OR date_part('year', v_dia)::int % 400 = 0;

  FOR r IN
    SELECT c.id,
           (v_may AND EXISTS (SELECT 1 FROM public.clientes_mayoristas cm
                               WHERE cm.customer_id = c.id AND cm.estado = 'aprobado')) AS es_mayorista
      FROM public.customers c
     WHERE c.fecha_nacimiento IS NOT NULL
       AND coalesce(c.acumula_puntos, true)
       AND c.acepta_programa_puntos IS DISTINCT FROM false
       AND NOT EXISTS (SELECT 1 FROM public.puntos_cuenta pc
                        WHERE pc.customer_id = c.id AND pc.fusionada_en IS NOT NULL)
       AND (to_char(c.fecha_nacimiento, 'MM-DD') = to_char(v_dia, 'MM-DD')
            OR (NOT v_bisiesto AND to_char(v_dia, 'MM-DD') = '02-28'
                AND to_char(c.fecha_nacimiento, 'MM-DD') = '02-29'))
       AND NOT EXISTS (SELECT 1 FROM public.puntos_lote l
                        WHERE l.customer_id = c.id AND l.origen = 'cumpleanos'
                          AND (date_part('year', l.ganado_el) = date_part('year', v_dia) OR l.ganado_el > v_dia - 300))
       AND NOT EXISTS (SELECT 1 FROM public.puntos_lote l
                        WHERE l.customer_id = c.id AND l.motivo ILIKE 'cortes%cumple%'
                          AND l.ganado_el >= v_dia - 60)
  LOOP
    IF r.es_mayorista THEN
      v_rango := public.mayorista_rango(r.id);
      v_mios := coalesce((SELECT b.puntos_cumpleanos FROM public.puntos_mayoreo_beneficios b WHERE b.clave = v_rango), v_pts);
    ELSIF v_niveles THEN
      v_mios := coalesce((public.puntos_nivel_de(public.puntos_compra_12m(r.id, v_dia), v_dia)).puntos_cumpleanos, v_pts);
    ELSE
      v_mios := v_pts;
    END IF;
    CONTINUE WHEN coalesce(v_mios, 0) <= 0;
    v_n := v_n + 1;
    v_total := v_total + v_mios;
    IF r.es_mayorista THEN v_n_may := v_n_may + 1; END IF;
    CONTINUE WHEN p_simular;
    INSERT INTO public.puntos_cuenta (customer_id) VALUES (r.id) ON CONFLICT (customer_id) DO NOTHING;
    INSERT INTO public.puntos_lote (customer_id, origen, puntos, restantes, ganado_el, vence_el, motivo)
    VALUES (r.id, 'cumpleanos', v_mios, v_mios, v_dia, public.puntos_vence_el(v_dia), 'Cortesía Cumpleaños');
    UPDATE public.puntos_cuenta
       SET saldo = saldo + v_mios, ganados = ganados + v_mios, updated_at = now()
     WHERE customer_id = r.id;
  END LOOP;

  RETURN json_build_object('dia', v_dia, 'simulado', p_simular, 'clientes', v_n, 'puntos', v_total,
                           'mayoristas', v_n_may);
END;
$function$;

-- ── Anonimizar y reactivar, desde su definición viva ───────────────────────
CREATE OR REPLACE FUNCTION public.datos_anonimizar_cliente(p_solicitud uuid, p_customer bigint, p_confirmacion text, p_sin_documento_motivo text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_emp uuid := public.auth_employee_id();
  v_emp_nombre text;
  v_eval jsonb;
  v_fichas bigint[];
  v_f bigint;
  v_id bigint;
  v_s public.solicitudes_datos;
  v_c public.customers;
  v_motivo text := nullif(btrim(coalesce(p_sin_documento_motivo, '')), '');
  v_puntos_total integer := 0;
  v_vencen integer;
  v_salida bigint;
  v_changelog bigint[] := '{}';
  v_nuevos bigint[];
  v_archivos text[] := '{}';
  v_conv bigint[];
  v_resumen jsonb;
  v_doc text;
  v_anon_name text;
BEGIN
  IF NOT (SELECT public.auth_can_edit_any(ARRAY['datos_personales'])) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF upper(btrim(coalesce(p_confirmacion, ''))) <> 'ANONIMIZAR' THEN
    RAISE EXCEPTION 'Para confirmar, escribe ANONIMIZAR.';
  END IF;

  -- La ficha se bloquea ANTES de evaluar: entre la evaluación y la escritura
  -- un sync no puede cambiarla (el hueco leer→escribir).
  PERFORM 1 FROM public.customers WHERE id = p_customer OR fusionada_en_id = p_customer FOR UPDATE;
  SELECT * INTO v_s FROM public.solicitudes_datos WHERE id = p_solicitud FOR SHARE;

  v_eval := public.datos_anonimizacion_evaluar(p_solicitud, p_customer);
  IF NOT (v_eval ->> 'puede')::boolean THEN
    RAISE EXCEPTION '%', v_eval -> 'bloqueos' ->> 0;
  END IF;
  IF (v_eval ->> 'requiere_motivo_sin_documento')::boolean AND (v_motivo IS NULL OR length(v_motivo) < 15) THEN
    RAISE EXCEPTION 'La ficha no tiene documento: escribe por qué es la de esta persona (al menos 15 caracteres).';
  END IF;
  v_fichas := ARRAY(SELECT jsonb_array_elements_text(v_eval -> 'fichas')::bigint);
  SELECT name INTO v_emp_nombre FROM public.employees WHERE id = v_emp;

  INSERT INTO public.clientes_anonimizados (customer_id, fichas, solicitud_id, anonimizada_por, sin_documento_motivo)
  VALUES (p_customer, v_fichas, p_solicitud, v_emp,
          CASE WHEN (v_eval ->> 'requiere_motivo_sin_documento')::boolean THEN v_motivo END)
  RETURNING id INTO v_id;

  -- ── 1 · La solicitud, al expediente (no se toca: es la prueba) ──────────
  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  VALUES (v_id, p_customer, 'solicitudes_datos', v_s.id::text, 'vaciada', to_jsonb(v_s));
  -- 'vaciada' aquí significa «copiada»: la solicitud queda intacta en su tabla.

  -- ── 2 · Las huellas (antes de borrar nada: salen de los datos de hoy) ───
  INSERT INTO public.clientes_anonimizados_huellas (tipo, huella, customer_id, anonimizacion_id)
  SELECT 'documento', h, p_customer, v_id FROM (
    SELECT DISTINCT public.datos_huella('documento', d) h
      FROM public.customers c,
           LATERAL unnest(ARRAY[c.dui, c.nit, c.pasaporte, v_s.identidad_numero, v_s.solicitante_numero]) d
     WHERE c.id = ANY (v_fichas)) x
   WHERE h IS NOT NULL
  ON CONFLICT (tipo, huella) DO UPDATE SET customer_id = EXCLUDED.customer_id,
                                           anonimizacion_id = EXCLUDED.anonimizacion_id, created_at = now();
  INSERT INTO public.clientes_anonimizados_huellas (tipo, huella, customer_id, anonimizacion_id)
  SELECT DISTINCT 'nombre', public.datos_huella('nombre', c.name), p_customer, v_id
    FROM public.customers c WHERE c.id = ANY (v_fichas) AND public.datos_huella('nombre', c.name) IS NOT NULL
  ON CONFLICT (tipo, huella) DO UPDATE SET customer_id = EXCLUDED.customer_id,
                                           anonimizacion_id = EXCLUDED.anonimizacion_id, created_at = now();

  -- ── 3 · Resguardo + borrar ───────────────────────────────────────────────
  -- Un macro por tabla sería más corto, pero escrito a mano se lee qué pasa
  -- con cada una: que es justo lo que alguien va a preguntar.
  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'consentimientos_cliente', t.id::text, 'borrada', to_jsonb(t)
    FROM public.consentimientos_cliente t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.consentimientos_cliente WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_cliente_aceptaciones', t.id::text, 'borrada', to_jsonb(t)
    FROM public.app_cliente_aceptaciones t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.app_cliente_aceptaciones WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'espejo_conflictos', t.id::text, 'borrada', to_jsonb(t)
    FROM public.espejo_conflictos t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.espejo_conflictos WHERE customer_id = ANY (v_fichas);

  -- El historial de cambios guarda los valores VIEJOS (el DUI, el teléfono…).
  -- Va ANTES de escribir los renglones nuevos de la caja. Y borrar lo
  -- pendiente es lo correcto: lo que se iba a mandar a la caja era un dato que
  -- ahora se quita.
  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'customers_changelog', t.id::text, 'borrada', to_jsonb(t)
    FROM public.customers_changelog t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.customers_changelog WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'clientes_por_revisar', t.id::text, 'borrada', to_jsonb(t)
    FROM public.clientes_por_revisar t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.clientes_por_revisar WHERE customer_id = ANY (v_fichas);

  -- Chat: los mensajes se van (con sus reacciones, en cascada); la
  -- conversación también, salvo que de ella cuelgue un incumplimiento —la
  -- medida del personal—, y entonces queda la cáscara sin texto.
  SELECT coalesce(array_agg(id), '{}') INTO v_conv FROM public.app_chat_conversaciones WHERE customer_id = ANY (v_fichas);
  v_archivos := v_archivos || coalesce((SELECT array_agg(m.foto_ruta) FROM public.app_chat_mensajes m
                                         WHERE m.conversacion_id = ANY (v_conv) AND m.foto_ruta IS NOT NULL), '{}');
  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, c.customer_id, 'app_chat_mensajes', m.id::text, 'borrada', to_jsonb(m)
    FROM public.app_chat_mensajes m JOIN public.app_chat_conversaciones c ON c.id = m.conversacion_id
   WHERE m.conversacion_id = ANY (v_conv);
  UPDATE public.app_chat_mensajes SET respuesta_a = NULL
   WHERE respuesta_a IN (SELECT id FROM public.app_chat_mensajes WHERE conversacion_id = ANY (v_conv));
  DELETE FROM public.app_chat_mensajes WHERE conversacion_id = ANY (v_conv);
  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, c.customer_id, 'app_chat_conversaciones', c.id::text,
         CASE WHEN EXISTS (SELECT 1 FROM public.app_chat_incumplimientos i WHERE i.conversacion_id = c.id)
              THEN 'vaciada' ELSE 'borrada' END, to_jsonb(c)
    FROM public.app_chat_conversaciones c WHERE c.id = ANY (v_conv);
  DELETE FROM public.app_chat_conversaciones c
   WHERE c.id = ANY (v_conv)
     AND NOT EXISTS (SELECT 1 FROM public.app_chat_incumplimientos i WHERE i.conversacion_id = c.id);
  UPDATE public.app_chat_conversaciones
     SET ultimo_texto = NULL, calificacion_comentario = NULL, etiquetas = NULL
   WHERE id = ANY (v_conv);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_cliente_fotos', t.customer_id::text, 'borrada', to_jsonb(t)
    FROM public.app_cliente_fotos t WHERE t.customer_id = ANY (v_fichas);
  v_archivos := v_archivos || coalesce((SELECT array_agg(ruta) FROM public.app_cliente_fotos
                                         WHERE customer_id = ANY (v_fichas) AND ruta IS NOT NULL), '{}');
  DELETE FROM public.app_cliente_fotos WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_cliente_preregistros', t.id::text, 'borrada', to_jsonb(t)
    FROM public.app_cliente_preregistros t WHERE t.customer_id = ANY (v_fichas);
  -- El preregistro se lleva en cascada sus sesiones; las aceptaciones ya se
  -- resguardaron arriba.
  DELETE FROM public.app_cliente_preregistros WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_cliente_avisos', t.id::text, 'borrada', to_jsonb(t)
    FROM public.app_cliente_avisos t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.app_cliente_avisos WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_cliente_correos', t.id::text, 'borrada', to_jsonb(t)
    FROM public.app_cliente_correos t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.app_cliente_correos WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_cliente_correo_envios', t.id::text, 'borrada', to_jsonb(t)
    FROM public.app_cliente_correo_envios t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.app_cliente_correo_envios WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_cliente_muestras', t.id::text, 'borrada', to_jsonb(t)
    FROM public.app_cliente_muestras t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.app_cliente_muestras WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_tratamientos', t.id::text, 'borrada', to_jsonb(t)
    FROM public.app_tratamientos t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.app_tratamientos WHERE customer_id = ANY (v_fichas);

  -- El contribuyente a cuyo nombre pide crédito fiscal (2026-12-22): su empresa.
  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'app_cliente_contribuyente', t.customer_id::text, 'borrada', to_jsonb(t)
    FROM public.app_cliente_contribuyente t WHERE t.customer_id = ANY (v_fichas);
  DELETE FROM public.app_cliente_contribuyente WHERE customer_id = ANY (v_fichas);

  -- ── 4 · Resguardo + vaciar ───────────────────────────────────────────────
  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'reclamos_clientes', t.id::text, 'vaciada',
         jsonb_build_object('id', t.id, 'cliente_nombre', t.cliente_nombre, 'cliente_telefono', t.cliente_telefono)
    FROM public.reclamos_clientes t WHERE t.customer_id = ANY (v_fichas);
  UPDATE public.reclamos_clientes SET cliente_nombre = NULL, cliente_telefono = NULL, updated_at = now()
   WHERE customer_id = ANY (v_fichas);

  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, t.customer_id, 'encuesta_cliente_respuestas', t.id::text, 'vaciada',
         jsonb_build_object('id', t.id, 'customer_id', t.customer_id, 'contacto_nombre', t.contacto_nombre,
                            'telefono', t.telefono, 'telefono_hash', t.telefono_hash)
    FROM public.encuesta_cliente_respuestas t WHERE t.customer_id = ANY (v_fichas);
  UPDATE public.encuesta_cliente_respuestas
     SET customer_id = NULL, contacto_nombre = NULL, telefono = NULL, telefono_hash = NULL
   WHERE customer_id = ANY (v_fichas);

  -- Reservas: la dirección de entrega es suya y no la exige ninguna ley. La
  -- receta se conserva si respaldó una dispensación (aprobada); la que nunca
  -- valió (vencida, cancelada o rechazada) se borra — la misma regla que
  -- «borrar mi cuenta» de la app.
  INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
  SELECT v_id, r.customer_id, 'app_reservas', r.id::text, 'vaciada',
         jsonb_build_object('id', r.id, 'direccion_entrega', r.direccion_entrega,
                            'receta_ruta', CASE WHEN r.receta_estado IS DISTINCT FROM 'aprobada'
                                                 AND (r.estado IN ('vencida', 'cancelada') OR r.receta_estado = 'rechazada')
                                                THEN r.receta_ruta END)
    FROM public.app_reservas r
   WHERE r.customer_id = ANY (v_fichas)
     AND (r.direccion_entrega IS NOT NULL OR r.receta_ruta IS NOT NULL);
  v_archivos := v_archivos || coalesce((
    SELECT array_agg(format('recetas/%s/%s/', r.branch_id, r.id))
      FROM public.app_reservas r
     WHERE r.customer_id = ANY (v_fichas) AND r.receta_ruta IS NOT NULL
       AND r.receta_estado IS DISTINCT FROM 'aprobada'
       AND (r.estado IN ('vencida', 'cancelada') OR r.receta_estado = 'rechazada')), '{}');
  UPDATE public.app_reservas r
     SET direccion_entrega = NULL,
         receta_ruta = CASE WHEN r.receta_estado IS DISTINCT FROM 'aprobada'
                             AND (r.estado IN ('vencida', 'cancelada') OR r.receta_estado = 'rechazada')
                            THEN NULL ELSE r.receta_ruta END
   WHERE r.customer_id = ANY (v_fichas)
     AND (r.direccion_entrega IS NOT NULL OR r.receta_ruta IS NOT NULL);

  -- ── 5 · Borrar sin resguardo (credenciales y telemetría) ────────────────
  DELETE FROM public.app_cliente_sesiones WHERE customer_id = ANY (v_fichas);
  DELETE FROM public.wallet_registros WHERE customer_id = ANY (v_fichas);
  DELETE FROM public.puntos_codigo_acceso WHERE customer_id = ANY (v_fichas);
  DELETE FROM public.app_cliente_referido_codigo WHERE customer_id = ANY (v_fichas);
  DELETE FROM public.app_historias_vistas WHERE customer_id = ANY (v_fichas);
  UPDATE public.app_errores SET customer_id = NULL WHERE customer_id = ANY (v_fichas);

  -- Las carpetas enteras del almacenamiento: las fotos del chat y del perfil
  -- se suben numeradas y sólo la última queda anotada en una fila.
  SELECT v_archivos || coalesce(array_agg(x), '{}') INTO v_archivos
    FROM (SELECT format('chat/%s/', f) x FROM unnest(v_fichas) f
          UNION ALL SELECT format('perfil/%s/', f) FROM unnest(v_fichas) f) y;

  -- ── 6 · Los puntos se pierden ────────────────────────────────────────────
  -- El mismo mecanismo que el vencimiento (`puntos_vencer_lotes`): una salida
  -- que consume los lotes, sin borrar historial. Tipo 'ajuste' con su motivo,
  -- para que el libro diga POR QUÉ salieron. Una cuenta fusionada en otra se
  -- salta: sus lotes ya viven en la principal, y el trigger
  -- `puntos_redirigir_libro` mandaría la salida allá.
  FOREACH v_f IN ARRAY v_fichas LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.puntos_cuenta WHERE customer_id = v_f AND fusionada_en IS NOT NULL);
    PERFORM 1 FROM public.puntos_lote WHERE customer_id = v_f AND restantes > 0 FOR UPDATE;
    SELECT coalesce(sum(restantes), 0)::integer INTO v_vencen FROM public.puntos_lote
     WHERE customer_id = v_f AND restantes > 0;
    CONTINUE WHEN v_vencen <= 0;
    INSERT INTO public.puntos_salida (customer_id, tipo, puntos, motivo)
    VALUES (v_f, 'ajuste', v_vencen,
            format('Datos anonimizados a pedido del titular (solicitud %s): los puntos se pierden', v_s.folio_txt))
    RETURNING id INTO v_salida;
    INSERT INTO public.puntos_salida_lote (salida_id, lote_id, puntos)
    SELECT v_salida, l.id, l.restantes FROM public.puntos_lote l WHERE l.customer_id = v_f AND l.restantes > 0
    ON CONFLICT (salida_id, lote_id) DO UPDATE SET puntos = puntos_salida_lote.puntos + EXCLUDED.puntos;
    UPDATE public.puntos_lote SET restantes = 0 WHERE customer_id = v_f AND restantes > 0;
    UPDATE public.puntos_cuenta
       SET saldo = greatest(saldo - v_vencen, 0), usados = usados + v_vencen, updated_at = now()
     WHERE customer_id = v_f;
    v_puntos_total := v_puntos_total + v_vencen;
  END LOOP;

  -- ── 7 · La ficha ─────────────────────────────────────────────────────────
  -- Se resguarda la fila ENTERA (to_jsonb) y se vacía. `acepta_programa_puntos
  -- = false` es «salió del programa» (cl. 12.2): `ventas_elegibles_puntos` ya
  -- no le acumula. `acumula_puntos` NO se toca: lo leen otros procesos vivos
  -- (ver memoria «un flag de datos despierta a un cron vivo»).
  FOREACH v_f IN ARRAY v_fichas LOOP
    SELECT * INTO v_c FROM public.customers WHERE id = v_f;
    INSERT INTO public.clientes_resguardo (anonimizacion_id, customer_id, tabla, fila_id, accion, datos)
    VALUES (v_id, v_f, 'customers', v_f::text, 'vaciada', to_jsonb(v_c));
    v_anon_name := 'CLIENTE ANÓNIMO #' || v_f;
    UPDATE public.customers SET
        name = v_anon_name, dui = NULL, nit = NULL, nrc = NULL, pasaporte = NULL,
        phone = NULL, telefono2 = NULL, email = NULL, direccion = NULL,
        fecha_nacimiento = NULL, notes = NULL,
        acepta_promociones = false, acepta_programa_puntos = false,
        anonimizada_at = now(), updated_at = now()
     WHERE id = v_f;
    -- El trigger `customers_tipo_persona` recalcula por el nombre nuevo; el
    -- tipo de persona no identifica a nadie y se deja como estaba.
    UPDATE public.customers SET tipo_persona = v_c.tipo_persona, tipo_persona_revisar = v_c.tipo_persona_revisar
     WHERE id = v_f AND (tipo_persona, tipo_persona_revisar) IS DISTINCT FROM (v_c.tipo_persona, v_c.tipo_persona_revisar);

    -- ── 8 · La ficha de la caja: el mismo camino que una edición del portal.
    -- Renglones en `customers_changelog`; los empuja `push-cliente-erp` (cron
    -- `drain-cliente-erp-queue`, cada 10 min). Ese empuje lee la ficha entera,
    -- cambia sólo estos campos y reenvía los 21, así que lo demás no se pierde.
    -- `valor_anterior` va NULL a propósito: el valor viejo vive en el resguardo,
    -- no en una tabla que lee media plataforma.
    IF v_c.erp_id IS NOT NULL THEN
      WITH ins AS (
        INSERT INTO public.customers_changelog (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
        SELECT v_f, x.campo, NULL, x.valor, v_emp, 'Anonimización a pedido del titular'
          FROM (VALUES ('name', v_anon_name), ('dui', NULL), ('nit', NULL), ('nrc', NULL),
                       ('pasaporte', NULL), ('phone', NULL), ('telefono2', NULL),
                       ('email', NULL), ('direccion', NULL)) AS x(campo, valor)
        RETURNING id)
      SELECT array_agg(id) INTO v_nuevos FROM ins;
      v_changelog := v_changelog || coalesce(v_nuevos, '{}');
    END IF;
  END LOOP;

  v_resumen := (v_eval -> 'conteos') || jsonb_build_object(
    'fichas', to_jsonb(v_fichas),
    'en_caja', (SELECT count(*) FROM public.customers WHERE id = ANY (v_fichas) AND erp_id IS NOT NULL));
  UPDATE public.clientes_anonimizados
     SET puntos_perdidos = v_puntos_total, changelog_ids = v_changelog,
         archivos_pendientes = (SELECT coalesce(array_agg(DISTINCT a), '{}') FROM unnest(v_archivos) a WHERE a IS NOT NULL),
         resumen = v_resumen
   WHERE id = v_id;

  INSERT INTO public.audit_logs (action, target_id, user_id, user_name, source, severity, details)
  VALUES ('ANONIMIZAR_CLIENTE', p_customer::text, v_emp, coalesce(v_emp_nombre, 'Portal'), 'ADMIN_PANEL', 'WARNING',
          jsonb_build_object('folio', v_s.folio_txt, 'solicitud_id', p_solicitud, 'anonimizacion_id', v_id,
                             'fichas', v_fichas, 'puntos_perdidos', v_puntos_total,
                             'sin_documento', v_motivo IS NOT NULL));

  RETURN json_build_object(
    'anonimizacion_id', v_id, 'customer_id', p_customer, 'fichas', v_fichas,
    'puntos_perdidos', v_puntos_total, 'caja_renglones', cardinality(v_changelog),
    'archivos', (SELECT archivos_pendientes FROM public.clientes_anonimizados WHERE id = v_id));
END $function$;

CREATE OR REPLACE FUNCTION public.datos_reactivar_cliente(p_documento text, p_motivo text, p_solicitud uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_emp uuid := public.auth_employee_id();
  v_emp_nombre text;
  v_motivo text := btrim(coalesce(p_motivo, ''));
  v_a public.clientes_anonimizados;
  v_r record;
  v_old public.customers;
  v_anon public.customers;
  v_changelog bigint[] := '{}';
  v_nuevos bigint[];
  v_conflicto text;
BEGIN
  IF NOT (SELECT public.auth_can_edit_any(ARRAY['datos_personales'])) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF length(v_motivo) < 10 THEN
    RAISE EXCEPTION 'Escribe cómo se comprobó que es la persona (al menos 10 caracteres).';
  END IF;
  SELECT a.* INTO v_a
    FROM public.clientes_anonimizados_huellas h
    JOIN public.clientes_anonimizados a ON a.id = h.anonimizacion_id AND a.reactivada_at IS NULL
   WHERE h.tipo = 'documento' AND h.huella = public.datos_huella('documento', p_documento)
   FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Con ese documento no hay datos anonimizados.';
  END IF;
  IF p_solicitud IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.solicitudes_datos WHERE id = p_solicitud) THEN
    RAISE EXCEPTION 'La solicitud indicada no existe';
  END IF;
  SELECT name INTO v_emp_nombre FROM public.employees WHERE id = v_emp;
  PERFORM 1 FROM public.customers WHERE id = ANY (v_a.fichas) FOR UPDATE;

  -- La ficha (y las fusionadas en ella), desde su fila resguardada.
  FOR v_r IN SELECT datos FROM public.clientes_resguardo
              WHERE anonimizacion_id = v_a.id AND tabla = 'customers' ORDER BY id
  LOOP
    v_old := jsonb_populate_record(NULL::public.customers, v_r.datos);
    SELECT * INTO v_anon FROM public.customers WHERE id = v_old.id;

    -- El nombre y el NIT son únicos. Si mientras estuvo anónima se abrió otra
    -- ficha con ellos, se dice cuál: unirlas es una decisión de una persona.
    SELECT format('la ficha #%s (%s)', c.id, CASE WHEN upper(btrim(c.name)) = upper(btrim(v_old.name)) THEN 'mismo nombre' ELSE 'mismo NIT' END)
      INTO v_conflicto
      FROM public.customers c
     WHERE c.id <> v_old.id
       AND (upper(btrim(c.name)) = upper(btrim(v_old.name)) OR (v_old.nit IS NOT NULL AND c.nit = v_old.nit))
     LIMIT 1;
    IF v_conflicto IS NOT NULL THEN
      RAISE EXCEPTION 'No se puede reactivar todavía: después de anonimizarla se abrió %. Primero fusiónalas desde Clientes.', v_conflicto;
    END IF;

    UPDATE public.customers SET
        name = v_old.name, dui = v_old.dui, nit = v_old.nit, nrc = v_old.nrc, pasaporte = v_old.pasaporte,
        phone = v_old.phone, telefono2 = v_old.telefono2, email = v_old.email, direccion = v_old.direccion,
        fecha_nacimiento = v_old.fecha_nacimiento, notes = v_old.notes,
        acepta_promociones = v_old.acepta_promociones, acepta_programa_puntos = v_old.acepta_programa_puntos,
        anonimizada_at = NULL, updated_at = now()
     WHERE id = v_old.id;
    UPDATE public.customers SET tipo_persona = v_old.tipo_persona, tipo_persona_revisar = v_old.tipo_persona_revisar
     WHERE id = v_old.id;

    -- La caja: los mismos renglones que la anonimización, con los datos de vuelta.
    IF v_anon.erp_id IS NOT NULL THEN
      WITH ins AS (
        INSERT INTO public.customers_changelog (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
        SELECT v_old.id, x.campo, x.antes, x.valor, v_emp, 'Reactivación a pedido del titular'
          FROM (VALUES ('name', v_anon.name, v_old.name), ('dui', NULL, v_old.dui), ('nit', NULL, v_old.nit),
                       ('nrc', NULL, v_old.nrc), ('pasaporte', NULL, v_old.pasaporte), ('phone', NULL, v_old.phone),
                       ('telefono2', NULL, v_old.telefono2), ('email', NULL, v_old.email),
                       ('direccion', NULL, v_old.direccion)) AS x(campo, antes, valor)
         WHERE x.valor IS DISTINCT FROM x.antes
        RETURNING id)
      SELECT array_agg(id) INTO v_nuevos FROM ins;
      v_changelog := v_changelog || coalesce(v_nuevos, '{}');
    END IF;
  END LOOP;

  -- Consentimientos y aceptaciones: la evidencia de lo que dijo, de vuelta en
  -- su tabla. Las aceptaciones pierden el enlace a la sesión o el preregistro,
  -- que ya no existen.
  INSERT INTO public.consentimientos_cliente
  SELECT (jsonb_populate_record(NULL::public.consentimientos_cliente, r.datos)).*
    FROM public.clientes_resguardo r
   WHERE r.anonimizacion_id = v_a.id AND r.tabla = 'consentimientos_cliente'
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.app_cliente_aceptaciones
  SELECT (jsonb_populate_record(NULL::public.app_cliente_aceptaciones,
            r.datos || jsonb_build_object('preregistro_id', NULL, 'sesion_id', NULL))).*
    FROM public.clientes_resguardo r
   WHERE r.anonimizacion_id = v_a.id AND r.tabla = 'app_cliente_aceptaciones'
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.app_cliente_contribuyente
  SELECT (jsonb_populate_record(NULL::public.app_cliente_contribuyente, r.datos)).*
    FROM public.clientes_resguardo r
   WHERE r.anonimizacion_id = v_a.id AND r.tabla = 'app_cliente_contribuyente'
  ON CONFLICT (customer_id) DO NOTHING;

  -- Lo vaciado vuelve a su fila (si la fila sigue existiendo).
  UPDATE public.reclamos_clientes t
     SET cliente_nombre = r.datos ->> 'cliente_nombre', cliente_telefono = r.datos ->> 'cliente_telefono', updated_at = now()
    FROM public.clientes_resguardo r
   WHERE r.anonimizacion_id = v_a.id AND r.tabla = 'reclamos_clientes' AND t.id::text = r.fila_id;
  UPDATE public.encuesta_cliente_respuestas t
     SET customer_id = (r.datos ->> 'customer_id')::bigint, contacto_nombre = r.datos ->> 'contacto_nombre',
         telefono = r.datos ->> 'telefono', telefono_hash = r.datos ->> 'telefono_hash'
    FROM public.clientes_resguardo r
   WHERE r.anonimizacion_id = v_a.id AND r.tabla = 'encuesta_cliente_respuestas' AND t.id::text = r.fila_id;
  -- La receta borrada no vuelve: el archivo ya no existe.
  UPDATE public.app_reservas t SET direccion_entrega = r.datos ->> 'direccion_entrega'
    FROM public.clientes_resguardo r
   WHERE r.anonimizacion_id = v_a.id AND r.tabla = 'app_reservas' AND t.id::text = r.fila_id
     AND r.datos ->> 'direccion_entrega' IS NOT NULL;

  -- Sin huellas: el buscador deja de decir «pidió anonimizarse» y una factura
  -- con su nombre vuelve a ligarse por el nombre, como cualquier otra.
  DELETE FROM public.clientes_anonimizados_huellas WHERE anonimizacion_id = v_a.id;

  UPDATE public.clientes_anonimizados
     SET reactivada_at = now(), reactivada_por = v_emp, reactivacion_motivo = v_motivo,
         reactivacion_solicitud = p_solicitud, reactivacion_changelog_ids = v_changelog
   WHERE id = v_a.id;

  INSERT INTO public.audit_logs (action, target_id, user_id, user_name, source, severity, details)
  VALUES ('REACTIVAR_CLIENTE', v_a.customer_id::text, v_emp, coalesce(v_emp_nombre, 'Portal'), 'ADMIN_PANEL', 'WARNING',
          jsonb_build_object('anonimizacion_id', v_a.id, 'motivo', v_motivo, 'solicitud_id', p_solicitud,
                             'puntos_no_vuelven', v_a.puntos_perdidos));

  RETURN json_build_object('customer_id', v_a.customer_id, 'anonimizacion_id', v_a.id,
                           'caja_renglones', cardinality(v_changelog), 'puntos_perdidos', v_a.puntos_perdidos);
END $function$;
-- jsonb-agg: app_datos_contribuyente arma la lista de los nombres de campo que cambiaron, ocho como mucho.
