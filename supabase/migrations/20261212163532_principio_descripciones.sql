SET lock_timeout = '5s';
-- Ola de la venta (16): «para qué sirve» cada producto, escrito por la IA por
-- PRINCIPIO ACTIVO y guardado como BORRADOR (usuario, 2026-12-12). Nada se
-- muestra hasta que alguien con `productos_editar_datos` lo aprueba.
--
-- La clave es la combinación de moléculas del producto, sin dosis y sin orden
-- («DIENOGEST + ETINILESTRADIOL»), sacada de `product_active_principles`: así
-- las presentaciones y marcas de la misma molécula comparten un texto y se
-- revisa una vez (~1,000 claves para ~1,760 productos). Los productos sin
-- principio activo (cosméticos, insumos) no llevan descripción.

-- La clave de un producto. NULL si no tiene principio activo útil.
CREATE OR REPLACE FUNCTION public.principio_clave(p_product integer)
 RETURNS text LANGUAGE sql STABLE
 SET search_path = public, extensions AS $f$
  SELECT nullif(string_agg(DISTINCT m, ' + ' ORDER BY m), '')
    FROM (SELECT upper(regexp_replace(btrim(public.f_unaccent(a.nombre)), '\s+', ' ', 'g')) AS m
            FROM public.product_active_principles a
           WHERE a.product_id = p_product) x
   WHERE length(m) >= 3 AND m NOT LIKE 'NO APLICA%' AND m <> 'INSUMO';
$f$;

CREATE TABLE IF NOT EXISTS public.principio_descripciones (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clave        text NOT NULL UNIQUE,
  texto        text NOT NULL CHECK (length(btrim(texto)) BETWEEN 10 AND 600),
  estado       text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'aprobada', 'rechazada')),
  modelo       text,
  revisado_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  revisado_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS principio_descripciones_estado_idx ON public.principio_descripciones (estado);
CREATE INDEX IF NOT EXISTS principio_descripciones_revisado_por_idx ON public.principio_descripciones (revisado_por);
DROP TRIGGER IF EXISTS principio_descripciones_updated_at ON public.principio_descripciones;
CREATE TRIGGER principio_descripciones_updated_at BEFORE UPDATE ON public.principio_descripciones
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
COMMENT ON TABLE public.principio_descripciones IS
  'Para qué sirve cada combinación de principios activos (clave de principio_clave). La escribe la IA (describir-principios, service_role) como borrador; sólo se muestra aprobada.';
ALTER TABLE public.principio_descripciones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS principio_descripciones_select ON public.principio_descripciones;
CREATE POLICY principio_descripciones_select ON public.principio_descripciones FOR SELECT TO authenticated
  USING (estado = 'aprobada' OR (SELECT public.auth_can_edit_any(ARRAY['productos_editar_datos'])));
REVOKE ALL ON public.principio_descripciones FROM anon;

-- Lo que se muestra: el texto APROBADO de cada producto (hasta 200 por vez).
CREATE OR REPLACE FUNCTION public.descripciones_de_productos(p_productos integer[])
 RETURNS json LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  SELECT coalesce(json_agg(json_build_object('product_id', x.id, 'principio', x.clave, 'texto', d.texto) ORDER BY x.id), '[]'::json)
    FROM (SELECT DISTINCT u.id, public.principio_clave(u.id) AS clave
            FROM unnest(p_productos[1:200]) u(id) WHERE u.id > 0) x
    JOIN public.principio_descripciones d ON d.clave = x.clave AND d.estado = 'aprobada'
   WHERE auth.uid() IS NOT NULL;
$f$;

-- La revisión: cada clave con su texto, cuántos productos la usan y tres de ejemplo.
CREATE OR REPLACE FUNCTION public.descripciones_lista(p_estado text DEFAULT 'borrador')
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
BEGIN
  IF NOT public.auth_can_edit_any(ARRAY['productos_editar_datos']) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  RETURN (
    WITH k AS MATERIALIZED (
      SELECT p.id, p.nombre, public.principio_clave(p.id) AS clave
        FROM public.products p
       WHERE p.activo IS DISTINCT FROM false
         AND EXISTS (SELECT 1 FROM public.product_active_principles a WHERE a.product_id = p.id))
    SELECT coalesce(json_agg(t ORDER BY t.productos DESC, t.principio), '[]'::json) FROM (
      SELECT d.id, d.clave AS principio, d.texto, d.estado, d.created_at, d.revisado_at,
             count(k.id) AS productos,
             (array_agg(k.nombre ORDER BY k.nombre))[1:3] AS ejemplos
        FROM public.principio_descripciones d
        LEFT JOIN k ON k.clave = d.clave
       WHERE p_estado IS NULL OR d.estado = p_estado
       GROUP BY d.id) t);
END $f$;

-- Aprobar o rechazar en bloque (hasta 1000). `p_texto` corrige el texto al
-- aprobar, y entonces va de a una.
CREATE OR REPLACE FUNCTION public.descripcion_decidir(p_ids bigint[], p_estado text, p_texto text DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id(); v_n int;
BEGIN
  IF v_emp IS NULL OR NOT public.auth_can_edit_any(ARRAY['productos_editar_datos']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_estado NOT IN ('aprobada', 'rechazada') THEN RAISE EXCEPTION 'Se aprueba o se rechaza.'; END IF;
  IF cardinality(coalesce(p_ids, '{}')) = 0 OR cardinality(p_ids) > 1000 THEN RAISE EXCEPTION 'Elige de 1 a 1000 descripciones.'; END IF;
  IF p_texto IS NOT NULL AND (cardinality(p_ids) <> 1 OR p_estado <> 'aprobada') THEN
    RAISE EXCEPTION 'El texto se corrige de a una descripción, al aprobarla.';
  END IF;
  IF p_texto IS NOT NULL AND length(btrim(p_texto)) NOT BETWEEN 10 AND 600 THEN
    RAISE EXCEPTION 'El texto va de 10 a 600 caracteres.';
  END IF;
  UPDATE public.principio_descripciones
     SET estado = p_estado, texto = coalesce(btrim(p_texto), texto), revisado_por = v_emp, revisado_at = now()
   WHERE id = ANY (p_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'DESCRIPCION_' || upper(p_estado), NULL,
          jsonb_build_object('ids', p_ids, 'n', v_n, 'texto_corregido', p_texto IS NOT NULL), 'ADMIN_PANEL');
  RETURN json_build_object('decididas', v_n, 'estado', p_estado);
END $f$;

-- Sólo servidor: las claves sin descripción, con productos de ejemplo.
CREATE OR REPLACE FUNCTION public.descripciones_por_escribir(p_n integer DEFAULT 200)
 RETURNS json LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  WITH k AS MATERIALIZED (
    SELECT p.nombre, public.principio_clave(p.id) AS clave
      FROM public.products p
     WHERE p.activo IS DISTINCT FROM false
       AND EXISTS (SELECT 1 FROM public.product_active_principles a WHERE a.product_id = p.id))
  SELECT coalesce(json_agg(t), '[]'::json) FROM (
    SELECT k.clave, (array_agg(k.nombre ORDER BY k.nombre))[1:3] AS ejemplos
      FROM k
     WHERE k.clave IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.principio_descripciones d WHERE d.clave = k.clave)
     GROUP BY k.clave ORDER BY k.clave
     LIMIT least(greatest(coalesce(p_n, 200), 1), 1000)) t;
$f$;

CREATE OR REPLACE FUNCTION public.descripciones_guardar(p_filas jsonb, p_modelo text)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_n int;
BEGIN
  INSERT INTO public.principio_descripciones (clave, texto, modelo)
  SELECT DISTINCT ON (btrim(x->>'clave')) btrim(x->>'clave'), btrim(x->>'texto'), left(p_modelo, 60)
    FROM jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) x
   WHERE length(btrim(coalesce(x->>'clave', ''))) >= 3
     AND length(btrim(coalesce(x->>'texto', ''))) BETWEEN 10 AND 600
  ON CONFLICT (clave) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $f$;

REVOKE EXECUTE ON FUNCTION public.principio_clave(integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.descripciones_de_productos(integer[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.descripciones_lista(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.descripcion_decidir(bigint[], text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.descripciones_por_escribir(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.descripciones_guardar(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.principio_clave(integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.descripciones_de_productos(integer[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.descripciones_lista(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.descripcion_decidir(bigint[], text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.descripciones_por_escribir(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.descripciones_guardar(jsonb, text) TO service_role;
