SET lock_timeout = '5s';

-- Códigos de barra ADEMÁS del principal (products.codigo_barras, que viene de
-- la ficha). Uno por fila: de otro proveedor, de una presentación, viejo que
-- todavía circula. Ver docs/PLAN-FICHA-DE-PRODUCTO-2026-12-07.md.
CREATE TABLE IF NOT EXISTS public.producto_codigos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  id_presentacion integer,
  codigo text NOT NULL CHECK (codigo ~ '^[0-9A-Za-z-]{4,30}$'),
  origen text NOT NULL DEFAULT 'portal' CHECK (origen IN ('portal','presentacion')),
  nota text,
  creado_por uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS producto_codigos_codigo_uq ON public.producto_codigos (upper(codigo));
CREATE INDEX IF NOT EXISTS producto_codigos_product_idx ON public.producto_codigos (product_id);
ALTER TABLE public.producto_codigos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS producto_codigos_select ON public.producto_codigos;
CREATE POLICY producto_codigos_select ON public.producto_codigos FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.producto_codigos FROM anon;

-- Lo de la ficha que la copia del catálogo no trae (marca, uso, exento,
-- fracción, proveedor). Lo escribe la función `ficha-producto` cada vez que
-- lee o guarda una ficha; en la 3.0 es la fuente.
CREATE TABLE IF NOT EXISTS public.producto_ficha (
  product_id integer PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  marca text,
  composicion text,
  exento boolean,
  venta_decimal boolean,
  proveedor_erp text,
  proveedor_nombre text,
  categoria_erp text,
  leido_el timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.producto_ficha ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS producto_ficha_select ON public.producto_ficha;
CREATE POLICY producto_ficha_select ON public.producto_ficha FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.producto_ficha FROM anon;

-- El buscador por código mira también los códigos de más.
CREATE OR REPLACE FUNCTION public.productos_por_codigo(p_search text)
 RETURNS integer[]
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  -- Cadena vacía o sin tokens ⇒ array vacío, NUNCA null: `= ANY(null)` es null
  -- y el planificador pierde la chance de descartar el OR. La guarda de
  -- `es_busqueda_de_codigo` va PRIMERO: con un término que no es un código esto
  -- cuesta cero. Desde 2026-12-07 también busca en producto_codigos.
  SELECT CASE WHEN NOT public.es_busqueda_de_codigo(p_search) THEN '{}'::integer[]
    ELSE coalesce((
      SELECT array_agg(DISTINCT x.id) FROM (
        SELECT p.id
        FROM public.products p
        WHERE coalesce(btrim(p.codigo_barras), '') <> ''
          AND public.norm_search(p.codigo_barras) LIKE ALL (
            ARRAY(SELECT '%' || tok || '%'
                  FROM unnest(string_to_array(public.norm_search(p_search), ' ')) tok
                  WHERE tok <> ''))
        UNION ALL
        SELECT c.product_id
        FROM public.producto_codigos c
        WHERE public.norm_search(c.codigo) LIKE ALL (
            ARRAY(SELECT '%' || tok || '%'
                  FROM unnest(string_to_array(public.norm_search(p_search), ' ')) tok
                  WHERE tok <> ''))
      ) x
    ), '{}'::integer[])
  END;
$function$;
