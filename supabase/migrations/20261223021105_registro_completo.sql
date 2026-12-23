-- Registro completo desde la app de clientes, sin código (2026-12-21).
-- VA DESPUÉS de compra_sin_cuenta.sql.
-- Quien se registra queda con su ficha en el momento, pero su DUI sólo está
-- DECLARADO: vive en `app_cuentas_por_confirmar`, no en `customers.dui`, y no
-- sirve para buscar puntos, ligar compras, unir fichas ni entrar a otra cuenta.
-- Pasa a la ficha sólo con «DUI visto» (`cliente_dui_visto`), que además
-- pregunta si el teléfono de la cuenta es el de la persona.
SET lock_timeout = '5s';

CREATE TABLE public.app_cuentas_por_confirmar (
  customer_id    bigint PRIMARY KEY REFERENCES public.customers(id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- por_confirmar: nadie ha visto el DUI · confirmada: completa ·
  -- por_revisar: DUI visto, pero ya es de otra ficha · ajena: el teléfono no
  -- era de la persona del DUI; se queda con lo que hizo quien la abrió.
  estado         text NOT NULL DEFAULT 'por_confirmar' CHECK (estado IN ('por_confirmar', 'confirmada', 'por_revisar', 'ajena')),
  dui_declarado  text CHECK (dui_declarado ~ '^[0-9]{9}$'),
  telefono       text CHECK (telefono ~ '^[0-9]{8}$'),
  confirmado_at  timestamptz,
  confirmado_por uuid REFERENCES public.employees(id),
  confirmado_en  text CHECK (confirmado_en IN ('entrega', 'ficha', 'canje')),
  pedido         text,
  CHECK ((confirmado_at IS NULL) = (estado = 'por_confirmar'))
);
COMMENT ON TABLE public.app_cuentas_por_confirmar IS
  'Fichas nacidas del registro en la app. Mientras estado no sea confirmada, la cuenta es limitada y dui_declarado no prueba nada.';
-- Una cuenta viva por DUI y teléfono; el mismo DUI desde otro teléfono es otra cuenta.
CREATE UNIQUE INDEX app_cuentas_por_confirmar_declarado_uq ON public.app_cuentas_por_confirmar (dui_declarado, telefono)
  WHERE estado IN ('por_confirmar', 'por_revisar');
ALTER TABLE public.app_cuentas_por_confirmar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_cuentas_por_confirmar FROM anon, authenticated;
GRANT SELECT ON public.app_cuentas_por_confirmar TO authenticated;
GRANT ALL ON public.app_cuentas_por_confirmar TO service_role;
CREATE POLICY app_cuentas_por_confirmar_select ON public.app_cuentas_por_confirmar FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('clientes', 'can_view'))
      OR (SELECT public.auth_has_module_permission('reservas', 'can_view'))
      OR (SELECT public.auth_has_module_permission('dash_reservas', 'can_view')));

-- El código por WhatsApp al registrarse, listo y apagado.
INSERT INTO public.security_config (key, estado, nota)
VALUES ('clientes_codigo_registro', 'observar',
        'App de clientes: código por WhatsApp al registrarse. observar = no se pide; exigir = se pide (además hacen falta WHATSAPP_TOKEN, WHATSAPP_PHONE_ID y WHATSAPP_PLANTILLA en la edge function).')
ON CONFLICT (key) DO NOTHING;

-- Crea la ficha, o deja el registro pendiente si algo choca con lo que ya hay.
-- Que el DUI ya sea de otra ficha NO frena ni se contesta: sólo es declarado,
-- y lo decide el «DUI visto». Frenan el nombre repetido (la base no admite dos
-- fichas iguales) y un teléfono de muchas fichas.
CREATE FUNCTION public.app_registro_crear(p jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_doc    text := regexp_replace(coalesce(p ->> 'documento', ''), '\D', '', 'g');
  v_tel    text := right(regexp_replace(coalesce(p ->> 'telefono', ''), '\D', '', 'g'), 8);
  v_nombre text := upper(btrim(regexp_replace(coalesce(p ->> 'nombre', ''), '\s+', ' ', 'g')));
  v_correo text := nullif(lower(btrim(coalesce(p ->> 'email', ''))), '');
  v_nac    date := nullif(p ->> 'fecha_nacimiento', '')::date;
  v_choque text;
  v_pre    public.app_cliente_preregistros%ROWTYPE;
  v_id     bigint;
BEGIN
  IF length(v_doc) <> 9 OR NOT public.es_dui_valido(v_doc) OR length(v_tel) <> 8
     OR length(v_nombre) NOT BETWEEN 5 AND 120 OR position(' ' IN v_nombre) = 0
     OR nullif(btrim(coalesce(p ->> 'departamento', '')), '') IS NULL
     OR nullif(btrim(coalesce(p ->> 'municipio', '')), '') IS NULL
     OR nullif(btrim(coalesce(p ->> 'distrito', '')), '') IS NULL THEN
    RAISE EXCEPTION 'DATOS_INVALIDOS';
  END IF;
  -- Dos envíos a la vez con el mismo DUI: entra uno y el otro ve lo que hizo.
  PERFORM pg_advisory_xact_lock(hashtextextended('app_registro:' || v_doc, 0));

  -- El mismo registro repetido (se cortó la respuesta): lo que ya creó.
  SELECT k.customer_id INTO v_id FROM public.app_cuentas_por_confirmar k
   WHERE k.dui_declarado = v_doc AND k.telefono = v_tel AND k.estado IN ('por_confirmar', 'por_revisar');
  IF FOUND THEN RETURN json_build_object('estado', 'creada', 'customer_id', v_id, 'ya', true); END IF;
  SELECT * INTO v_pre FROM public.app_cliente_preregistros
   WHERE documento = v_doc AND telefono = v_tel AND estado = 'pendiente';
  IF FOUND THEN RETURN json_build_object('estado', 'pendiente', 'preregistro_id', v_pre.id); END IF;

  v_choque := CASE
    WHEN EXISTS (SELECT 1 FROM public.customers c
                  WHERE c.search_name = lower(translate(v_nombre, 'ÁÉÍÓÚÜÑáéíóúüñ', 'aeiouunaeiouun'))
                     OR upper(btrim(c.name)) = v_nombre) THEN 'nombre'
    WHEN public.es_cliente_mostrador(v_nombre, NULL)
      OR v_nombre ~ '^(CLIENTES? VARIOS|CLIENTE FRECUENTE|CONSUMIDOR FINAL)' THEN 'nombre'
    -- Un teléfono de muchas fichas no deja volver a entrar: que lo vea la sucursal.
    WHEN NOT public.telefono_identifica(v_tel) THEN 'telefono'
    WHEN (SELECT count(*) FROM public.app_cuentas_por_confirmar k
           WHERE k.telefono = v_tel AND k.estado <> 'confirmada') >= 3 THEN 'telefono'
  END;

  IF v_choque IS NULL THEN
    BEGIN
      INSERT INTO public.customers (name, phone, email, departamento, municipio, distrito, categoria, fecha_nacimiento)
      VALUES (v_nombre, left(v_tel, 4) || '-' || right(v_tel, 4), v_correo,
              p ->> 'departamento', p ->> 'municipio', p ->> 'distrito', 'Consumidor', v_nac)
      RETURNING id INTO v_id;
      INSERT INTO public.app_cuentas_por_confirmar (customer_id, dui_declarado, telefono) VALUES (v_id, v_doc, v_tel);
    EXCEPTION WHEN unique_violation THEN v_id := NULL; v_choque := 'nombre';
    END;
  END IF;

  INSERT INTO public.app_cliente_preregistros
    (nombre, documento, telefono, email, fecha_nacimiento, acepta_programa, acepta_promociones, version_aviso,
     estado, customer_id, resuelto_at)
  VALUES (v_nombre, v_doc, v_tel, v_correo, v_nac, true, coalesce((p ->> 'acepta_promociones')::boolean, false), p ->> 'version_aviso',
          CASE WHEN v_id IS NULL THEN 'pendiente' ELSE 'vinculado' END, v_id, CASE WHEN v_id IS NOT NULL THEN now() END)
  RETURNING * INTO v_pre;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, source, severity, details)
  VALUES (NULL, 'App de clientes', 'APP_REGISTRO_COMPLETO', coalesce(v_id::text, v_pre.id::text), 'SYSTEM', 'INFO',
          jsonb_build_object('customer_id', v_id, 'preregistro_id', v_pre.id, 'por_revisar', v_choque));

  RETURN json_build_object('estado', CASE WHEN v_id IS NULL THEN 'pendiente' ELSE 'creada' END,
                           'customer_id', v_id, 'preregistro_id', v_pre.id, 'nuevo', true);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_registro_crear(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_registro_crear(jsonb) TO service_role;


-- Volver a entrar a la cuenta que uno abrió: el DUI declarado sólo vale con el
-- mismo teléfono y sólo abre ESA cuenta. Una ficha unida a otra no abre nada.
CREATE FUNCTION public.app_cuenta_declarada(p_dui text, p_telefono text)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT k.customer_id FROM public.app_cuentas_por_confirmar k
    JOIN public.customers c ON c.id = k.customer_id AND c.deshabilitada_at IS NULL AND c.fusionada_en_id IS NULL AND c.anonimizada_at IS NULL
   WHERE k.dui_declarado = p_dui AND k.telefono = p_telefono AND k.estado IN ('por_confirmar', 'por_revisar');
$function$;
REVOKE EXECUTE ON FUNCTION public.app_cuenta_declarada(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_cuenta_declarada(text, text) TO service_role;

-- El mismo DUI declarado puede quedar pendiente desde dos teléfonos: si no,
-- quien lo escribiera primero dejaría afuera a su dueño.
DROP INDEX public.app_cliente_preregistros_doc_pendiente_uq;
CREATE UNIQUE INDEX app_cliente_preregistros_doc_pendiente_uq ON public.app_cliente_preregistros (documento, telefono) WHERE estado = 'pendiente';

-- La compra sin cuenta no se liga a estas fichas (la llama `invitado_ficha`).
CREATE OR REPLACE FUNCTION public.cliente_por_confirmar(p_customer_id bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$ SELECT EXISTS (SELECT 1 FROM public.app_cuentas_por_confirmar WHERE customer_id = p_customer_id AND estado <> 'confirmada') $function$;
REVOKE EXECUTE ON FUNCTION public.cliente_por_confirmar(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_por_confirmar(bigint) TO authenticated, service_role;

-- Por qué se cerró una sesión, cuando la app tiene que explicarlo.
ALTER TABLE public.app_cliente_sesiones ADD COLUMN revocada_motivo text;

-- «DUI visto»: el único camino que lleva el DUI declarado a la ficha. Contesta
-- dos cosas con la persona presente: vi su DUI, y si el teléfono es el suyo.
CREATE FUNCTION public.cliente_dui_visto(
  p_customer_id bigint, p_en text, p_telefono_es_suyo boolean, p_telefono_nuevo text DEFAULT NULL, p_pedido text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_emp   uuid := (SELECT public.auth_employee_id());
  v_quien text;
  v_nuevo text := right(regexp_replace(coalesce(p_telefono_nuevo, ''), '\D', '', 'g'), 8);
  k       public.app_cuentas_por_confirmar%ROWTYPE;
  c       public.customers%ROWTYPE;
  v_dui   text;
  v_otra  bigint;
  v_ficha bigint;
  v_estado text;
BEGIN
  IF v_emp IS NULL OR NOT (
       (SELECT public.auth_can_edit_any(ARRAY['clientes']))
       OR (SELECT public.auth_has_module_permission('clientes_crear', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_en IS NULL OR p_en NOT IN ('entrega', 'ficha', 'canje') THEN RAISE EXCEPTION 'LUGAR_INVALIDO'; END IF;
  IF p_telefono_es_suyo IS NULL THEN RAISE EXCEPTION 'FALTA_TELEFONO'; END IF;
  IF p_en = 'entrega' AND NOT EXISTS (SELECT 1 FROM public.app_reservas r WHERE r.pedido = p_pedido AND r.customer_id = p_customer_id) THEN
    RAISE EXCEPTION 'PEDIDO_NO_ES_DEL_CLIENTE';
  END IF;

  SELECT * INTO k FROM public.app_cuentas_por_confirmar WHERE customer_id = p_customer_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_ESTA_POR_CONFIRMAR'; END IF;
  IF k.estado <> 'por_confirmar' THEN RETURN json_build_object('ok', true, 'ya', true, 'estado', k.estado); END IF;
  SELECT * INTO c FROM public.customers WHERE id = p_customer_id FOR UPDATE;
  IF k.dui_declarado IS NULL OR c.deshabilitada_at IS NOT NULL OR c.anonimizada_at IS NOT NULL THEN
    RAISE EXCEPTION 'NO_ESTA_POR_CONFIRMAR';
  END IF;
  -- Dos cuentas con el mismo DUI declarado, confirmadas a la vez: en fila.
  PERFORM pg_advisory_xact_lock(hashtextextended('app_registro:' || k.dui_declarado, 0));
  v_dui := left(k.dui_declarado, 8) || '-' || right(k.dui_declarado, 1);
  SELECT e.name INTO v_quien FROM public.employees e WHERE e.id = v_emp;
  SELECT x.id INTO v_otra FROM public.customers x
   WHERE x.id <> p_customer_id AND x.fusionada_en_id IS NULL AND x.anonimizada_at IS NULL
     AND k.dui_declarado IN (regexp_replace(coalesce(x.dui, ''), '\D', '', 'g'), regexp_replace(coalesce(x.nit, ''), '\D', '', 'g'))
   ORDER BY x.id LIMIT 1;

  IF p_telefono_es_suyo THEN
    v_estado := CASE WHEN v_otra IS NULL THEN 'confirmada' ELSE 'por_revisar' END;
    v_ficha := p_customer_id;
    UPDATE public.app_cuentas_por_confirmar
       SET estado = v_estado, confirmado_at = now(), confirmado_por = v_emp, confirmado_en = p_en,
           pedido = CASE WHEN p_en = 'entrega' THEN p_pedido END,
           dui_declarado = CASE WHEN v_otra IS NOT NULL THEN dui_declarado END
     WHERE customer_id = p_customer_id;
    -- Se vuelve a entrar: quien la hubiera abierto con el DUI y el teléfono de
    -- otra persona no pasa a la cuenta completa con el aparato que ya tenía.
    UPDATE public.app_cliente_sesiones
       SET revocada_at = now(), push_token = NULL, revocada_motivo = CASE WHEN v_otra IS NULL THEN 'dui_confirmado' ELSE 'dui_por_revisar' END
     WHERE customer_id = p_customer_id AND revocada_at IS NULL;
    DELETE FROM public.app_cliente_dispositivos WHERE customer_id = p_customer_id AND verificado_por IS DISTINCT FROM 'whatsapp';
    IF v_otra IS NULL THEN
      UPDATE public.customers SET dui = v_dui, phone = left(k.telefono, 4) || '-' || right(k.telefono, 4), updated_at = now()
       WHERE id = p_customer_id;
      -- El cambio viaja a la caja si la ficha ya tiene número allá.
      INSERT INTO public.customers_changelog (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
      VALUES (p_customer_id, 'dui', c.dui, v_dui, v_emp, v_quien);
    END IF;
  ELSE
    -- El teléfono es de otra persona: la cuenta se queda con lo que hizo y
    -- quien muestra el DUI empieza la suya. Nada pasa de una a otra.
    IF v_nuevo !~ '^[267][0-9]{7}$' OR v_nuevo = k.telefono THEN RAISE EXCEPTION 'TELEFONO_INVALIDO'; END IF;
    IF NOT public.telefono_identifica(v_nuevo) THEN RAISE EXCEPTION 'TELEFONO_COMPARTIDO'; END IF;
    IF v_otra IS NULL AND c.erp_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.preventas p WHERE p.customer_id = p_customer_id AND p.estado IN ('enviando', 'viva', 'sin_enlace')) THEN
      RAISE EXCEPTION 'VENTA_EN_CURSO';
    END IF;
    v_estado := 'ajena';
    UPDATE public.app_cuentas_por_confirmar
       SET estado = 'ajena', confirmado_at = now(), confirmado_por = v_emp, confirmado_en = p_en,
           pedido = CASE WHEN p_en = 'entrega' THEN p_pedido END, dui_declarado = NULL
     WHERE customer_id = p_customer_id;
    UPDATE public.app_cliente_sesiones SET revocada_at = now(), push_token = NULL
     WHERE customer_id = p_customer_id AND revocada_at IS NULL;
    DELETE FROM public.app_cliente_codigos_entrada WHERE customer_id = p_customer_id AND usado_at IS NULL;
    -- El registro guardaba ese DUI al lado del teléfono de otra persona.
    DELETE FROM public.app_cliente_preregistros WHERE customer_id = p_customer_id;

    IF v_otra IS NULL THEN
      -- El nombre y el número de la caja son de quien muestra el DUI. La
      -- cuenta anterior se da de alta aparte si le hace falta.
      UPDATE public.customers SET name = left(c.name, 90) || ' (CUENTA ANTERIOR ' || c.id || ')', erp_id = NULL, updated_at = now()
       WHERE id = p_customer_id;
      IF c.erp_id IS NOT NULL THEN
        INSERT INTO public.clientes_alta_erp AS a (customer_id, estado, permitir_crear) VALUES (p_customer_id, 'pendiente', true)
        ON CONFLICT (customer_id) DO UPDATE SET estado = 'pendiente', permitir_crear = true, intentos = 0, ultimo_intento_at = NULL, tomado_hasta = NULL;
      END IF;
      INSERT INTO public.customers (name, erp_id, dui, phone, categoria)
      VALUES (c.name, c.erp_id, v_dui, left(v_nuevo, 4) || '-' || right(v_nuevo, 4), 'Consumidor') RETURNING id INTO v_ficha;
      IF c.erp_id IS NULL THEN
        INSERT INTO public.clientes_alta_erp (customer_id, creado_por) VALUES (v_ficha, v_emp);
      ELSE
        INSERT INTO public.customers_changelog (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
        VALUES (v_ficha, 'dui', NULL, v_dui, v_emp, v_quien),
               (v_ficha, 'phone', c.phone, left(v_nuevo, 4) || '-' || right(v_nuevo, 4), v_emp, v_quien);
      END IF;
    ELSE
      v_ficha := v_otra;
    END IF;
  END IF;

  -- El DUI ya era de una ficha: no se une ni se corrige solo.
  IF v_otra IS NOT NULL AND (p_telefono_es_suyo OR NOT EXISTS (
       SELECT 1 FROM public.customers x WHERE x.id = v_otra
          AND v_nuevo IN (right(regexp_replace(coalesce(x.phone, ''), '\D', '', 'g'), 8), right(regexp_replace(coalesce(x.telefono2, ''), '\D', '', 'g'), 8)))) THEN
    INSERT INTO public.clientes_por_revisar (name, motivo, detalle, customer_id, datos)
    SELECT x.name, 'dui_declarado',
           CASE WHEN p_telefono_es_suyo
                THEN format('Mostró su DUI y su teléfono, y ese DUI ya es de «%s». Si es la misma persona, une la cuenta «%s» con esa ficha.', x.name, c.name)
                ELSE format('Mostró su DUI, que ya es de «%s», y su teléfono no es el de la ficha. Corrige el teléfono si es la misma persona.', x.name) END,
           v_otra, jsonb_build_object('cuenta_id', p_customer_id, 'ficha_id', v_otra, 'telefono', CASE WHEN p_telefono_es_suyo THEN k.telefono ELSE v_nuevo END)
      FROM public.customers x WHERE x.id = v_otra;
  END IF;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, source, severity, details)
  VALUES (v_emp, v_quien, 'CLIENTE_DUI_VISTO', p_customer_id::text, 'ADMIN_PANEL', CASE WHEN p_telefono_es_suyo THEN 'INFO' ELSE 'WARNING' END,
          jsonb_build_object('customer_id', p_customer_id, 'en', p_en, 'telefono_es_suyo', p_telefono_es_suyo, 'estado', v_estado,
                             'ficha', v_ficha, 'por_revisar', v_otra IS NOT NULL, 'pedido', CASE WHEN p_en = 'entrega' THEN p_pedido END));
  RETURN json_build_object('ok', true, 'estado', v_estado, 'customer_id', v_ficha, 'por_revisar', v_otra IS NOT NULL);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.cliente_dui_visto(bigint, text, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_dui_visto(bigint, text, boolean, text, text) TO authenticated, service_role;

ALTER TABLE public.clientes_por_revisar DROP CONSTRAINT clientes_por_revisar_motivo_check;
ALTER TABLE public.clientes_por_revisar ADD CONSTRAINT clientes_por_revisar_motivo_check CHECK (motivo IN (
  'fiscal_congelado', 'nombre_repetido', 'dui_repetido', 'nit_repetido', 'fusion_dudosa', 'rechazo_persistente',
  'erp_id_inexistente', 'erp_rechaza_duplicado', 'sin_numero_erp', 'fusion_con_puntos', 'dui_declarado'));

-- Lo que nadie puede hacer con una ficha por confirmar, venga de donde venga:
-- ponerle el DUI por otro lado, o unirla (como origen o como destino).
CREATE FUNCTION public.customers_guardar_por_confirmar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.fusionada_en_id IS DISTINCT FROM OLD.fusionada_en_id AND NEW.fusionada_en_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.app_cuentas_por_confirmar k
                  WHERE k.customer_id IN (NEW.id, NEW.fusionada_en_id) AND k.estado IN ('por_confirmar', 'ajena')) THEN
    RAISE EXCEPTION 'DUI_POR_CONFIRMAR' USING HINT = 'Primero hay que ver el DUI del cliente.';
  END IF;
  IF NEW.dui IS DISTINCT FROM OLD.dui AND NEW.dui IS NOT NULL AND public.cliente_por_confirmar(NEW.id) THEN
    IF (SELECT auth.role()) = 'authenticated' THEN
      RAISE EXCEPTION 'DUI_POR_CONFIRMAR' USING HINT = 'El DUI se guarda con «DUI visto».';
    END IF;
    NEW.dui := OLD.dui;   -- la copia automática trae el de otra persona con el mismo nombre
  END IF;
  IF NEW.anonimizada_at IS NOT NULL AND OLD.anonimizada_at IS NULL THEN
    UPDATE public.app_cuentas_por_confirmar SET dui_declarado = NULL, telefono = NULL WHERE customer_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.customers_guardar_por_confirmar() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER customers_guardar_por_confirmar BEFORE UPDATE OF dui, fusionada_en_id, anonimizada_at ON public.customers
  FOR EACH ROW WHEN (NEW.dui IS DISTINCT FROM OLD.dui OR NEW.fusionada_en_id IS DISTINCT FROM OLD.fusionada_en_id
                     OR NEW.anonimizada_at IS DISTINCT FROM OLD.anonimizada_at)
  EXECUTE FUNCTION public.customers_guardar_por_confirmar();

CREATE FUNCTION public.puntos_cuenta_guardar_por_confirmar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.app_cuentas_por_confirmar k
              WHERE k.customer_id IN (NEW.customer_id, NEW.fusionada_en) AND k.estado IN ('por_confirmar', 'ajena')) THEN
    RAISE EXCEPTION 'DUI_POR_CONFIRMAR' USING HINT = 'Primero hay que ver el DUI del cliente.';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.puntos_cuenta_guardar_por_confirmar() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER puntos_cuenta_guardar_por_confirmar BEFORE UPDATE OF fusionada_en ON public.puntos_cuenta
  FOR EACH ROW WHEN (NEW.fusionada_en IS NOT NULL AND NEW.fusionada_en IS DISTINCT FROM OLD.fusionada_en)
  EXECUTE FUNCTION public.puntos_cuenta_guardar_por_confirmar();

-- Los avisos de una cuenta limitada: ofertas y lo que pidió ella misma en la
-- app. Se decide al ANOTAR el aviso: la bandeja y el teléfono salen de la misma
-- fila, así que ninguno puede enseñar más que el otro.
CREATE FUNCTION public.app_avisos_de_cuenta_por_confirmar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_ref text := regexp_replace(coalesce(NEW.ref, ''), '^.*:', '');
BEGIN
  IF NOT public.cliente_por_confirmar(NEW.customer_id) THEN RETURN NEW; END IF;
  IF NEW.tipo IN ('reserva', 'receta') AND NEW.ref !~ 'saldo|encargo'
     AND NOT EXISTS (SELECT 1 FROM public.app_reservas r
                      WHERE r.customer_id = NEW.customer_id AND r.origen <> 'app' AND v_ref IN (r.id::text, r.pedido)) THEN
    RETURN NEW;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_avisos_de_cuenta_por_confirmar() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER app_avisos_de_cuenta_por_confirmar BEFORE INSERT ON public.app_cliente_avisos
  FOR EACH ROW WHEN (NEW.tipo <> 'oferta') EXECUTE FUNCTION public.app_avisos_de_cuenta_por_confirmar();

-- Con el código por WhatsApp encendido, se pide ANTES de crear nada: lo escrito
-- espera aquí y todavía no hay ficha.
ALTER TABLE public.app_cliente_codigos_entrada ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE public.app_cliente_codigos_entrada ADD CONSTRAINT app_cliente_codigos_entrada_de_quien
  CHECK (customer_id IS NOT NULL OR al_verificar ? 'registro');

-- Al unir dos fichas, la sesión pasa a la principal. Si venía de una cuenta sin
-- DUI visto, entraría completa a la de otra persona: se cierra.
CREATE FUNCTION public.app_sesion_de_cuenta_por_confirmar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.app_cuentas_por_confirmar WHERE customer_id = OLD.customer_id AND estado IN ('por_confirmar', 'ajena')) THEN
    NEW.revocada_at := coalesce(NEW.revocada_at, now());
    NEW.push_token := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.app_sesion_de_cuenta_por_confirmar() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER app_sesion_de_cuenta_por_confirmar BEFORE UPDATE OF customer_id ON public.app_cliente_sesiones
  FOR EACH ROW WHEN (OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id)
  EXECUTE FUNCTION public.app_sesion_de_cuenta_por_confirmar();

-- La sucursal encuentra la ficha por el DUI declarado; la pantalla la marca.
CREATE FUNCTION public.clientes_por_dui_declarado(p_q text)
 RETURNS SETOF bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT k.customer_id FROM public.app_cuentas_por_confirmar k
   WHERE k.dui_declarado = regexp_replace(p_q, '\D', '', 'g') AND k.estado IN ('por_confirmar', 'por_revisar')
     AND p_q ~ '^[0-9 -]+$';
$function$;
REVOKE EXECUTE ON FUNCTION public.clientes_por_dui_declarado(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clientes_por_dui_declarado(text) TO authenticated, service_role;

-- Alta en la caja, y las dos funciones que cambian de lo que hay hoy.
CREATE OR REPLACE FUNCTION public.clientes_alta_erp_tomar(p_customer_id bigint DEFAULT NULL::bigint, p_limite integer DEFAULT 5)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_rol text := coalesce(current_setting('request.jwt.claims', true)::json ->> 'role', '');
  v_ids bigint[];
  v_out json;
BEGIN
  IF v_rol <> 'service_role' THEN
    IF p_customer_id IS NULL
       OR NOT ((SELECT public.auth_has_module_permission('clientes_crear', 'can_view'))
               OR (SELECT public.auth_can_edit_any(ARRAY['clientes']))) THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Las candidatas, bloqueadas para que dos llamadas no tomen la misma.
  SELECT array_agg(c.id) INTO v_ids
  FROM (
    SELECT c.id
      FROM public.customers c
      LEFT JOIN public.clientes_alta_erp a ON a.customer_id = c.id
     WHERE c.erp_id IS NULL                       -- barato primero: ~100 de 29 mil
       AND public.cliente_necesita_alta_erp(c)
       AND (p_customer_id IS NULL OR c.id = p_customer_id)
       AND coalesce(a.estado, 'pendiente') <> 'hecha'
       AND (a.tomado_hasta IS NULL OR a.tomado_hasta < now())
       -- Registrada en la app y sin DUI visto: el cron espera al primer pedido.
       AND (p_customer_id IS NOT NULL
            OR NOT EXISTS (SELECT 1 FROM public.app_cuentas_por_confirmar k
                            WHERE k.customer_id = c.id AND k.estado <> 'confirmada')
            OR EXISTS (SELECT 1 FROM public.app_reservas r WHERE r.customer_id = c.id))
       -- El cron no reintenta lo que necesita una persona, y espera entre
       -- intentos: 10 min, 20, 40… hasta 6 h.
       AND (p_customer_id IS NOT NULL OR (
             coalesce(a.estado, 'pendiente') = 'pendiente'
             AND (a.ultimo_intento_at IS NULL
                  OR a.ultimo_intento_at < now() - least(interval '6 hours',
                       interval '10 minutes' * power(2, greatest(a.intentos - 1, 0))))))
     ORDER BY c.id
     LIMIT CASE WHEN p_customer_id IS NULL THEN greatest(1, least(p_limite, 20)) ELSE 1 END
     FOR UPDATE OF c SKIP LOCKED
  ) c;

  IF v_ids IS NULL THEN RETURN '[]'::json; END IF;

  INSERT INTO public.clientes_alta_erp AS a (customer_id, intentos, ultimo_intento_at, tomado_hasta, estado)
  SELECT unnest(v_ids), 1, now(), now() + interval '3 minutes', 'pendiente'
  ON CONFLICT (customer_id) DO UPDATE
     SET intentos = a.intentos + 1, ultimo_intento_at = now(),
         tomado_hasta = now() + interval '3 minutes',
         estado = 'pendiente';

  SELECT coalesce(json_agg(json_build_object(
           'customer_id', c.id, 'name', c.name, 'nit', c.nit, 'dui', c.dui, 'nrc', c.nrc,
           'pasaporte', c.pasaporte, 'phone', c.phone, 'telefono2', c.telefono2,
           'email', c.email, 'direccion', c.direccion, 'departamento', c.departamento,
           'municipio', c.municipio, 'distrito', c.distrito, 'categoria', c.categoria,
           'giro', c.giro, 'retencion_pct', c.retencion_pct,
           'fecha_nacimiento', c.fecha_nacimiento,
           -- Sin DUI probado: la caja no la empareja por el puro nombre.
           'por_confirmar', public.cliente_por_confirmar(c.id),
           -- ¿Se puede CREAR en la caja si no se encuentra? Ver el encabezado.
           'puede_crear', (a.creado_por IS NOT NULL OR a.permitir_crear
                           OR EXISTS (SELECT 1 FROM public.app_cuentas_por_confirmar k WHERE k.customer_id = c.id)
                           OR c.notes = 'Creada en la caja para una inyección')) ORDER BY c.id), '[]'::json)
    INTO v_out
    FROM public.customers c
    JOIN public.clientes_alta_erp a ON a.customer_id = c.id
   WHERE c.id = ANY (v_ids);
  RETURN v_out;
END;
$function$;

CREATE OR REPLACE FUNCTION public.busqueda_clientes(p_q text)
 RETURNS TABLE(id bigint, puntaje numeric, aproximado boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
DECLARE
  v_tok  jsonb := public.busqueda_palabras(p_q);
  v_pats text[];
  v_idx  text;
  v_n    int;
  v_declaradas boolean;
BEGIN
  IF jsonb_array_length(v_tok) = 0 THEN RETURN; END IF;
  -- El DUI que alguien declaró al registrarse en la app (2026-12-21).
  RETURN QUERY SELECT d, 100::numeric, false FROM public.clientes_por_dui_declarado(p_q) d;
  v_declaradas := FOUND;

  v_pats := public.busqueda_prefiltro(v_tok);
  v_idx  := public.busqueda_la_mas_larga(v_pats);

  RETURN QUERY
  SELECT x.id, x.s, false
  FROM (
    SELECT c.id,
           public.busqueda_puntaje(v_tok, ARRAY[c.nombre_busq, c.ids_busq],
                                          ARRAY[c.nombre_comp, c.ids_comp])::numeric AS s
    FROM public.customers c
    -- Un patrón solo, sobre la MISMA expresión del índice de trigramas, es lo
    -- que lo deja entrar: `~ ALL (arreglo)` no puede, y recorría las 28,000
    -- fichas en cada búsqueda.
    WHERE (c.nombre_busq || ' ' || c.nombre_comp || ' ' || c.ids_busq || ' ' || c.ids_comp) ~ v_idx
      AND (c.nombre_busq || ' ' || c.nombre_comp || ' ' || c.ids_busq || ' ' || c.ids_comp) ~ ALL (v_pats)
      AND c.deshabilitada_at IS NULL  -- fusionada: no se ofrece
  ) x
  WHERE x.s > 0;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 OR v_declaradas THEN RETURN; END IF;

  -- Aproximada, sólo sobre el NOMBRE (un NIT o un teléfono no se «parecen»:
  -- son o no son). Los trigramas eligen a los 300 más cercanos; el parecido
  -- exacto —el mismo de JS— decide.
  RETURN QUERY
  SELECT x.id, x.s * 50, true
  FROM (
    SELECT c.id,
           public.busqueda_parecido(v_tok, ARRAY[c.nombre_busq], ARRAY[c.nombre_comp]) AS s
    FROM (
      SELECT c0.id, c0.nombre_busq, c0.nombre_comp
      FROM public.customers c0
      WHERE public.word_similarity(public.norm_busqueda(p_q), c0.nombre_busq) >= 0.3
        AND c0.deshabilitada_at IS NULL
      ORDER BY public.word_similarity(public.norm_busqueda(p_q), c0.nombre_busq) DESC
      LIMIT 300
    ) c
  ) x
  WHERE x.s >= 0.75;
END;
$function$;

CREATE OR REPLACE FUNCTION public.telefono_identifica(p_telefono text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  -- Desde cuántas fichas un número deja de ser de una familia.
  TOPE constant integer := 10;
  v_tel text := right(regexp_replace(coalesce(p_telefono, ''), '\D', '', 'g'), 8);
  v_n integer;
BEGIN
  IF length(v_tel) <> 8 THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.branches b
              WHERE v_tel IN (right(regexp_replace(coalesce(b.phone, ''), '\D', '', 'g'), 8),
                              right(regexp_replace(coalesce(b.cell, ''), '\D', '', 'g'), 8))) THEN
    RETURN false;
  END IF;
  -- El LIMIT corta apenas llega al tope. Las fusionadas no cuentan: son la
  -- misma persona que su ficha principal.
  SELECT count(*) INTO v_n FROM (
    SELECT 1 FROM public.customers c
     WHERE c.fusionada_en_id IS NULL AND c.anonimizada_at IS NULL
       -- Lo que alguien escribió al registrarse no le quita el número a su dueño.
       AND NOT EXISTS (SELECT 1 FROM public.app_cuentas_por_confirmar k WHERE k.customer_id = c.id AND k.estado <> 'confirmada')
       AND v_tel IN (right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 8),
                     right(regexp_replace(coalesce(c.telefono2, ''), '\D', '', 'g'), 8))
     LIMIT TOPE) x;
  RETURN v_n < TOPE;
END;
$function$;
