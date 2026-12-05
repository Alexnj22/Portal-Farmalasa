-- ═══════════════════════════════════════════════════════════════════════════
-- Emisión propia de la farmacia — el esquema (paso 1 de la migración del
-- portal a sistema único; plan en docs/hacienda/README.md).
-- ═══════════════════════════════════════════════════════════════════════════
-- Prefijo `emision_` y no `dte_`: `dte_*` ya son las tablas que VIGILAN los DTE
-- que emite el sistema de la caja. Éstas son las del portal EMITIENDO.
--
-- ── La numeración es por establecimiento (Normativa DTE v2.0, regla 7.1.2) ──
-- «No podrá asignarse la numeración consecutiva por Punto de Ventas o por tipo
-- de documento, salvo autorización expresa por medio de resolución». Un solo
-- contador por establecimiento, ambiente y año, compartido por todas las cajas
-- y todos los tipos. El sistema de la caja numera hoy por tipo (medido el
-- 2026-12-05: S003 va por la factura 50,147 y por el CCF 98), así que el día
-- que una sucursal pasa al portal su contador arranca por ENCIMA del mayor
-- número que el sistema de la caja usó ese año, en cualquier tipo
-- (`emision_iniciar_contador`). Nunca emiten los dos en el mismo
-- establecimiento: `emite_desde` es el corte.
--
-- ── Las cajas no se autorizan ante Hacienda ─────────────────────────────────
-- En el esquema 2.0 `codEstable`/`codPuntoVenta` son «asignado por el
-- contribuyente». Una caja nueva es una fila nueva aquí, sin trámite.
--
-- Todo nace vacío: el emisor y sus sucursales se cargan aparte, con datos
-- verificados. Ninguna tabla caliente se toca.
-- Probada en el entorno de pruebas el 2026-12-05 (execute_sql): numera en 00,
-- frena en 01 sin corte y sin contador, el contador nunca baja.

SET lock_timeout = '5s';

-- ── El emisor ──────────────────────────────────────────────────────────────
CREATE TABLE public.emision_emisor (
    id                  smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nombre              text NOT NULL,
    nombre_comercial    text,
    nit                 text NOT NULL UNIQUE CHECK (nit ~ '^[0-9]{9}$|^[0-9]{14}$'),
    nrc                 text NOT NULL CHECK (nrc ~ '^[0-9]{2,8}$'),
    cod_actividad       text NOT NULL CHECK (cod_actividad ~ '^[0-9]{5,6}$'),
    desc_actividad      text NOT NULL,
    departamento        text NOT NULL,
    municipio           text NOT NULL,
    distrito            text NOT NULL,
    complemento         text NOT NULL,
    telefono            text NOT NULL,
    correo              text NOT NULL,
    -- 00 pruebas / 01 producción. Arranca en pruebas: pasar a 01 es una
    -- decisión del usuario, no un detalle de configuración.
    ambiente            text NOT NULL DEFAULT '00' CHECK (ambiente IN ('00','01')),
    activo              boolean NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.emision_emisor IS
  'La farmacia como emisor de DTE desde el portal. Las credenciales de Hacienda NO viven aquí: son secretos de la función que emite.';

-- ── Establecimientos: cada sucursal y su código del número de control ─────
CREATE TABLE public.emision_establecimientos (
    id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    emisor_id             smallint NOT NULL REFERENCES public.emision_emisor(id),
    branch_id             bigint NOT NULL UNIQUE REFERENCES public.branches(id),
    -- M/B/S/P + 3 dígitos (Manual Funcional v2.0 §XI).
    codigo                text NOT NULL CHECK (codigo ~ '^[MBSP][0-9]{3}$'),
    -- CAT-009: 01 sucursal, 02 casa matriz, 04 bodega, 07 predio.
    tipo_establecimiento  text NOT NULL CHECK (tipo_establecimiento IN ('01','02','04','07')),
    -- Dirección del establecimiento (CAT-012/013/008).
    departamento          text NOT NULL,
    municipio             text NOT NULL,
    distrito              text NOT NULL,
    complemento           text NOT NULL,
    telefono              text,
    -- Desde cuándo emite el PORTAL en este establecimiento. NULL = todavía
    -- emite el sistema de la caja, y el portal no puede emitir aquí en
    -- producción.
    emite_desde           timestamptz,
    created_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (emisor_id, codigo)
);
CREATE INDEX emision_establecimientos_emisor ON public.emision_establecimientos (emisor_id);

-- ── Puntos de venta: cada caja ─────────────────────────────────────────────
CREATE TABLE public.emision_puntos_venta (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    establecimiento_id bigint NOT NULL REFERENCES public.emision_establecimientos(id),
    codigo             text NOT NULL CHECK (codigo ~ '^P[0-9]{3}$'),
    nombre             text NOT NULL,
    activo             boolean NOT NULL DEFAULT true,
    created_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (establecimiento_id, codigo)
);

-- ── El contador: uno por establecimiento, ambiente y año ──────────────────
CREATE TABLE public.emision_correlativos (
    establecimiento_id bigint NOT NULL REFERENCES public.emision_establecimientos(id),
    ambiente           text NOT NULL CHECK (ambiente IN ('00','01')),
    anio               smallint NOT NULL,
    ultimo             bigint NOT NULL DEFAULT 0 CHECK (ultimo >= 0 AND ultimo <= 999999999999999),
    created_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (establecimiento_id, ambiente, anio)
);

-- ── Los documentos emitidos ────────────────────────────────────────────────
CREATE TABLE public.emision_documentos (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    establecimiento_id  bigint NOT NULL REFERENCES public.emision_establecimientos(id),
    punto_venta_id      bigint NOT NULL REFERENCES public.emision_puntos_venta(id),
    ambiente            text NOT NULL CHECK (ambiente IN ('00','01')),
    -- Los cuatro que la farmacia tiene autorizados (desde 2025-04-29).
    tipo                text NOT NULL CHECK (tipo IN ('01','03','05','14')),
    codigo_generacion   uuid NOT NULL UNIQUE,
    numero_control      text NOT NULL UNIQUE CHECK (length(numero_control) = 31),
    fec_emi             date NOT NULL,
    hor_emi             time NOT NULL,
    relacionado_id      bigint REFERENCES public.emision_documentos(id),
    total_pagar         numeric(14,2) NOT NULL,
    json                jsonb NOT NULL,
    firmado             text,
    -- sin_firmar · firmado · sellado · rechazado · contingencia · invalidado
    estado              text NOT NULL CHECK (estado IN ('sin_firmar','firmado','sellado','rechazado','contingencia','invalidado')),
    sello_recibido      text CHECK (sello_recibido IS NULL OR length(sello_recibido) = 40),
    fh_procesamiento    text,
    codigo_msg          text,
    descripcion_msg     text,
    observaciones_mh    jsonb NOT NULL DEFAULT '[]'::jsonb,
    intentos            smallint NOT NULL DEFAULT 0,
    ultimo_intento_at   timestamptz,
    invalidado_at       timestamptz,
    invalidacion_json   jsonb,
    -- Las pruebas de certificación se marcan para contarlas aparte.
    es_prueba_certificacion boolean NOT NULL DEFAULT false,
    creado_por          uuid REFERENCES public.employees(id),
    created_at          timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT emision_documentos_sellado_con_sello CHECK (estado NOT IN ('sellado','invalidado') OR sello_recibido IS NOT NULL),
    CONSTRAINT emision_documentos_firmado_con_firma CHECK (estado = 'sin_firmar' OR firmado IS NOT NULL),
    CONSTRAINT emision_documentos_prueba_en_pruebas CHECK (NOT es_prueba_certificacion OR ambiente = '00')
);
CREATE INDEX emision_documentos_establecimiento ON public.emision_documentos (establecimiento_id);
CREATE INDEX emision_documentos_punto_venta ON public.emision_documentos (punto_venta_id);
CREATE INDEX emision_documentos_relacionado ON public.emision_documentos (relacionado_id) WHERE relacionado_id IS NOT NULL;
CREATE INDEX emision_documentos_pendientes ON public.emision_documentos (estado) WHERE estado IN ('sin_firmar','firmado','contingencia');

-- ── Cada llamada a Hacienda, con su respuesta ─────────────────────────────
CREATE TABLE public.emision_intentos (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    documento_id  bigint REFERENCES public.emision_documentos(id),
    operacion     text NOT NULL CHECK (operacion IN ('transmitir','consultar','invalidar','contingencia','auth')),
    http          smallint,
    respuesta     jsonb,
    error         text,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX emision_intentos_documento ON public.emision_intentos (documento_id);
CREATE INDEX emision_intentos_created ON public.emision_intentos (created_at);

-- ── El token de Hacienda (24 h); sólo lo ve el servidor ───────────────────
CREATE TABLE public.emision_mh_token (
    emisor_id   smallint NOT NULL REFERENCES public.emision_emisor(id),
    ambiente    text NOT NULL CHECK (ambiente IN ('00','01')),
    token       text NOT NULL,
    obtenido_at timestamptz NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (emisor_id, ambiente)
);

-- ── RLS: leer con Facturación; escribir sólo el servidor ──────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['emision_emisor','emision_establecimientos','emision_puntos_venta',
                           'emision_correlativos','emision_documentos','emision_intentos'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT public.auth_has_module_permission(''facturacion'', ''can_view'')))', t || '_select', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

ALTER TABLE public.emision_mh_token ENABLE ROW LEVEL SECURITY;
CREATE POLICY emision_mh_token_servidor ON public.emision_mh_token FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.emision_mh_token FROM anon, authenticated;
GRANT ALL ON public.emision_mh_token TO service_role;

-- ── El siguiente número de control ────────────────────────────────────────
-- Sólo el servidor: es parte de armar el documento. En producción exige que
-- el establecimiento ya emita desde el portal y que su contador se haya
-- iniciado (si no, el número podría repetir uno del sistema de la caja).
CREATE OR REPLACE FUNCTION public.emision_siguiente_correlativo(
    p_establecimiento bigint, p_ambiente text, p_anio smallint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE v bigint;
BEGIN
    IF p_ambiente = '01' THEN
        IF NOT EXISTS (SELECT 1 FROM emision_establecimientos
                        WHERE id = p_establecimiento AND emite_desde IS NOT NULL AND emite_desde <= now()) THEN
            RAISE EXCEPTION 'este establecimiento todavía factura con el sistema de la caja';
        END IF;
        UPDATE emision_correlativos SET ultimo = ultimo + 1
         WHERE establecimiento_id = p_establecimiento AND ambiente = '01' AND anio = p_anio
        RETURNING ultimo INTO v;
        IF v IS NULL THEN
            RAISE EXCEPTION 'el contador de % no se ha iniciado: correr emision_iniciar_contador', p_anio;
        END IF;
        RETURN v;
    END IF;
    INSERT INTO emision_correlativos AS c (establecimiento_id, ambiente, anio, ultimo)
    VALUES (p_establecimiento, p_ambiente, p_anio, 1)
    ON CONFLICT (establecimiento_id, ambiente, anio) DO UPDATE SET ultimo = c.ultimo + 1
    RETURNING ultimo INTO v;
    RETURN v;
END $$;
REVOKE EXECUTE ON FUNCTION public.emision_siguiente_correlativo(bigint, text, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.emision_siguiente_correlativo(bigint, text, smallint) TO service_role;

-- El arranque de producción de un establecimiento: el contador del año parte
-- del mayor número que el sistema de la caja usó en ESE establecimiento ese
-- año, en cualquier tipo y cualquier caja. La copia de ventas puede no tener
-- el último número del día del corte, así que `p_minimo` lleva el que se lee
-- en el sistema de la caja al apagarlo: gana el mayor. Se puede correr de
-- nuevo: nunca baja el contador.
CREATE OR REPLACE FUNCTION public.emision_iniciar_contador(p_establecimiento bigint, p_anio smallint, p_minimo bigint DEFAULT 0)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE v_codigo text; v_max bigint;
BEGIN
    SELECT codigo INTO v_codigo FROM emision_establecimientos WHERE id = p_establecimiento;
    IF v_codigo IS NULL THEN RAISE EXCEPTION 'establecimiento % no existe', p_establecimiento; END IF;
    SELECT coalesce(max(right(numero_control, 15)::bigint), 0) INTO v_max
      FROM sales_invoices
     WHERE numero_control LIKE 'DTE-__-' || v_codigo || 'P___-%'
       AND numero_control ~ '^DTE-[0-9]{2}-[MBSP][0-9]{3}P[0-9]{3}-[0-9]{15}$'
       AND fecha >= make_date(p_anio, 1, 1) AND fecha < make_date(p_anio + 1, 1, 1);
    INSERT INTO emision_correlativos AS c (establecimiento_id, ambiente, anio, ultimo)
    VALUES (p_establecimiento, '01', p_anio, greatest(v_max, coalesce(p_minimo, 0)))
    ON CONFLICT (establecimiento_id, ambiente, anio) DO UPDATE SET ultimo = greatest(c.ultimo, EXCLUDED.ultimo);
    RETURN (SELECT ultimo FROM emision_correlativos
             WHERE establecimiento_id = p_establecimiento AND ambiente = '01' AND anio = p_anio);
END $$;
REVOKE EXECUTE ON FUNCTION public.emision_iniciar_contador(bigint, smallint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.emision_iniciar_contador(bigint, smallint, bigint) TO service_role;

-- ── Retención: los intentos se guardan 2 años ─────────────────────────────
-- Es el registro de cada llamada a Hacienda; el documento y su sello viven en
-- `emision_documentos`, que no se purga.
SELECT cron.schedule('purgar-emision-intentos-mensual', '15 7 1 * *',
  $$DELETE FROM public.emision_intentos WHERE created_at < now() - interval '2 years'$$);
