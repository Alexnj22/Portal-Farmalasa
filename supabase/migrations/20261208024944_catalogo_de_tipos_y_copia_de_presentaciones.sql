SET lock_timeout = '5s';

-- Paso 1 de docs/PLAN-PRESENTACIONES-VINETAS-Y-PRECIOS-2026-12-07.md.
--
-- 1) El catálogo de TIPOS del portal: pocos, sin cantidades en el nombre. El
--    del sistema de origen (`presentaciones`) tiene 232 filas con CAJA cuatro
--    veces y la cantidad pegada al nombre («CAJA X 30 TAB»). Cada tipo del
--    portal escribe en el sistema de origen con UN id (`erp_id`), el más usado.
-- 2) `presentacion_tipo_erp`: a qué tipo del portal corresponde cada id del
--    sistema de origen, y lo que el nombre traía de más (`contenido`).
-- 3) `producto_presentaciones`: la copia de cada presentación con SU clave
--    (`id_prp`). `product_precios` usa «producto + id de tipo» y no distingue
--    dos presentaciones del mismo tipo (dos viñetas de la misma caja). La
--    llena la lectura de la ficha (`ficha-producto` y `leer-fichas-productos`)
--    y trae lo que la copia del catálogo no trae: el código de cada una.

CREATE TABLE IF NOT EXISTS public.presentacion_tipos (
  id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre text NOT NULL UNIQUE,
  erp_id integer,
  es_oferta boolean NOT NULL DEFAULT false,
  orden smallint NOT NULL DEFAULT 100,
  activo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.presentacion_tipos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS presentacion_tipos_select ON public.presentacion_tipos;
CREATE POLICY presentacion_tipos_select ON public.presentacion_tipos FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.presentacion_tipos FROM anon;

CREATE TABLE IF NOT EXISTS public.presentacion_tipo_erp (
  erp_id integer PRIMARY KEY,
  tipo_id smallint NOT NULL REFERENCES public.presentacion_tipos(id),
  nombre_erp text NOT NULL,
  contenido text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS presentacion_tipo_erp_tipo_idx ON public.presentacion_tipo_erp (tipo_id);
ALTER TABLE public.presentacion_tipo_erp ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS presentacion_tipo_erp_select ON public.presentacion_tipo_erp;
CREATE POLICY presentacion_tipo_erp_select ON public.presentacion_tipo_erp FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.presentacion_tipo_erp FROM anon;

-- El tipo del portal que le toca a un nombre del sistema de origen.
CREATE OR REPLACE FUNCTION public.tipo_portal_de_nombre(p_nombre text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, extensions AS $$
  SELECT CASE
    WHEN n ~ '^(FCO|FRSCO|FRASCO)' THEN 'Frasco'
    WHEN n ~ '^(MEDIA )?CAJA' THEN 'Caja'
    WHEN n ~ '^BLISTER' THEN 'Blíster'
    WHEN n ~ '^BOTELLA' THEN 'Botella'
    WHEN n ~ '^BOTE' THEN 'Bote'
    WHEN n ~ '^(DOS )?BOLSA' THEN 'Bolsa'
    WHEN n ~ '^(\d+ |DIEZ )?SOBRE' THEN 'Sobre'
    WHEN n ~ '^(\d+ )?UNIDAD' THEN 'Unidad'
    WHEN n ~ '^LATA' THEN 'Lata'
    WHEN n ~ '^TUBO' THEN 'Tubo'
    WHEN n ~ '^GOTAS' THEN 'Gotas'
    WHEN n ~ '^TARRO' THEN 'Tarro'
    WHEN n ~ '^(PAQUETE|(MEDIA )?DOCENA)' THEN 'Paquete'
    WHEN n ~ '^PAR\M' THEN 'Par'
    WHEN n ~ '^TIRA' THEN 'Tira'
    WHEN n ~ '^OFERTA' THEN 'Oferta'
    WHEN n ~ '^FARDO' THEN 'Fardo'
    WHEN n ~ '^CARTON' THEN 'Cartón'
    WHEN n ~ '^SPRAY' THEN 'Spray'
    WHEN n ~ '^GEL' THEN 'Gel'
    WHEN n ~ '^DISPENSADOR' THEN 'Dispensador'
    WHEN n ~ '^MONODOSIS' THEN 'Monodosis'
    ELSE initcap(n)
  END
  FROM (SELECT upper(regexp_replace(btrim(coalesce(p_nombre, '')), '\s+', ' ', 'g')) AS n) x;
$$;
REVOKE EXECUTE ON FUNCTION public.tipo_portal_de_nombre(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.tipo_portal_de_nombre(text) TO authenticated, service_role;

-- Siembra: un tipo por nombre del portal; su erp_id es el id más usado entre
-- los que caen en él (preferido el de nombre «pelado», sin cantidad).
WITH m AS (
  SELECT t.id AS erp_id, t.tipo AS nombre_erp, public.tipo_portal_de_nombre(t.tipo) AS nombre,
         upper(btrim(t.tipo)) = upper(public.tipo_portal_de_nombre(t.tipo))
           OR upper(btrim(t.tipo)) = translate(upper(public.tipo_portal_de_nombre(t.tipo)), 'ÍÓ', 'IO') AS pelado,
         (SELECT count(*) FROM public.product_precios p WHERE p.id_presentacion = t.id AND p.activo) AS usos
  FROM public.presentaciones t
), canon AS (
  SELECT DISTINCT ON (nombre) nombre, erp_id FROM m ORDER BY nombre, pelado DESC, usos DESC, erp_id
), usos AS (
  SELECT nombre, sum(usos) AS usos FROM m GROUP BY nombre
)
INSERT INTO public.presentacion_tipos (nombre, erp_id, es_oferta, orden)
SELECT c.nombre, c.erp_id, c.nombre = 'Oferta',
       (row_number() OVER (ORDER BY u.usos DESC, c.nombre))::smallint
FROM canon c JOIN usos u USING (nombre)
ON CONFLICT (nombre) DO NOTHING;

INSERT INTO public.presentacion_tipo_erp (erp_id, tipo_id, nombre_erp, contenido)
SELECT t.id, pt.id, t.tipo,
       nullif(btrim(regexp_replace(upper(btrim(t.tipo)),
         '^(MEDIA |DOS |DIEZ |\d+ )?(FCO|FRSCO|FRASCO|CAJA|BLISTER|BOTELLA|BOTE|BOLSAS?|SOBRES?|UNIDAD(ES)?|LATA|TUBO|GOTAS|TARRO|PAQUETE|DOCENA|PAR|TIRA|OFERTA|FARDO|CARTON|SPRAY|GEL|DISPENSADOR|MONODOSIS)\s*', '')), '')
FROM public.presentaciones t
JOIN public.presentacion_tipos pt ON pt.nombre = public.tipo_portal_de_nombre(t.tipo)
ON CONFLICT (erp_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.producto_presentaciones (
  id_prp integer PRIMARY KEY,
  product_id integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  tipo_erp integer NOT NULL,
  descripcion text,
  unidades integer NOT NULL,
  costo numeric,
  codigo text,
  precios numeric[] NOT NULL DEFAULT '{}',
  oculta boolean NOT NULL DEFAULT false,
  en_sistema boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS producto_presentaciones_product_idx ON public.producto_presentaciones (product_id);
ALTER TABLE public.producto_presentaciones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS producto_presentaciones_select ON public.producto_presentaciones;
CREATE POLICY producto_presentaciones_select ON public.producto_presentaciones FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.producto_presentaciones FROM anon;

-- Guarda las presentaciones leídas de UNA ficha. Escribe sólo lo que cambió
-- (regla de syncs recurrentes) y marca `en_sistema = false` las que ya no
-- vienen. Nunca borra.
CREATE OR REPLACE FUNCTION public.guardar_copia_presentaciones(p_product_id integer, p_filas jsonb)
 RETURNS integer LANGUAGE plpgsql SET search_path = public, extensions AS $$
DECLARE n integer := 0; k integer;
BEGIN
  INSERT INTO public.producto_presentaciones AS d
    (id_prp, product_id, tipo_erp, descripcion, unidades, costo, codigo, precios, oculta, en_sistema)
  SELECT (f->>'id_prp')::int, p_product_id, (f->>'id_presentacion')::int, f->>'descripcion',
         (f->>'unidades')::int, (f->>'costo')::numeric, nullif(btrim(f->>'barcode'), ''),
         ARRAY(SELECT x::numeric FROM jsonb_array_elements_text(f->'precios') x),
         coalesce((f->>'oculta')::boolean, false), true
  FROM jsonb_array_elements(p_filas) f
  WHERE (f->>'id_prp') ~ '^\d+$' AND (f->>'id_prp')::int > 0
  ON CONFLICT (id_prp) DO UPDATE SET
    product_id = EXCLUDED.product_id, tipo_erp = EXCLUDED.tipo_erp, descripcion = EXCLUDED.descripcion,
    unidades = EXCLUDED.unidades, costo = EXCLUDED.costo, codigo = EXCLUDED.codigo,
    precios = EXCLUDED.precios, oculta = EXCLUDED.oculta, en_sistema = true, updated_at = now()
  WHERE (d.product_id, d.tipo_erp, d.descripcion, d.unidades, d.costo, d.codigo, d.precios, d.oculta, d.en_sistema)
    IS DISTINCT FROM
        (EXCLUDED.product_id, EXCLUDED.tipo_erp, EXCLUDED.descripcion, EXCLUDED.unidades, EXCLUDED.costo,
         EXCLUDED.codigo, EXCLUDED.precios, EXCLUDED.oculta, true);
  GET DIAGNOSTICS n = ROW_COUNT;

  UPDATE public.producto_presentaciones d SET en_sistema = false, updated_at = now()
  WHERE d.product_id = p_product_id AND d.en_sistema
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_filas) f WHERE (f->>'id_prp') = d.id_prp::text);
  GET DIAGNOSTICS k = ROW_COUNT;
  RETURN n + k;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guardar_copia_presentaciones(integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guardar_copia_presentaciones(integer, jsonb) TO service_role;

-- Qué fichas leer: las de productos activos que nunca se leyeron y, después,
-- las leídas hace más tiempo. Devuelve un array (sin el techo de 1000 filas).
CREATE OR REPLACE FUNCTION public.fichas_por_leer(p_n integer)
 RETURNS integer[] LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT coalesce(array_agg(id), '{}') FROM (
    SELECT p.id FROM public.products p
    LEFT JOIN public.producto_ficha f ON f.product_id = p.id
    WHERE p.activo
    ORDER BY f.leido_el NULLS FIRST, p.id
    LIMIT greatest(1, least(p_n, 200))
  ) x;
$$;
REVOKE EXECUTE ON FUNCTION public.fichas_por_leer(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fichas_por_leer(integer) TO service_role;
