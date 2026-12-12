SET lock_timeout = '5s';
-- Ola de la venta (11) y canje de puntos: clasificar el catálogo por categoría
-- con IA (usuario, 2026-12-12). Dos partes:
--
-- 1) El catálogo de categorías es la tabla `product_categories` (nunca una
--    lista escrita a mano). El usuario aprobó agregar 7 y ampliar el nombre de
--    2 —ningún producto las usaba (0 y 0), y el nombre sólo vive en la siembra
--    de pruebas—. «Hogar y Varios» canjea puntos como todas: sólo Conveniencia
--    y Recargas de Saldo no canjean.
--
-- 2) Lo que propone la IA va a BORRADOR (`producto_categoria_propuestas`).
--    Nada toca `products.tipo_medicamento` —ni el canje, que lo decide esa
--    categoría— hasta que alguien con `productos_editar_datos` lo apruebe. Una
--    propuesta que cambia el canje (entra o sale de una categoría que no
--    canjea) exige confirmarlo aparte: así las recargas no se mueven sin verlo.
INSERT INTO public.product_categories (id, nombre, canjea_puntos)
SELECT v.id, v.nombre, true
  FROM (VALUES (40, 'Corticoides'), (41, 'Relajantes Musculares'), (42, 'Nutrición Clínica'),
               (43, 'Higiene Femenina'), (44, 'Incontinencia y Adulto Mayor'), (45, 'Hidratación Oral'),
               (46, 'Hogar y Varios')) v(id, nombre)
 WHERE NOT EXISTS (SELECT 1 FROM public.product_categories c WHERE c.id = v.id OR c.nombre = v.nombre);
UPDATE public.product_categories SET nombre = 'Oftálmicos y Óticos'
 WHERE id = 13 AND nombre = 'Oftalmológicos'
   AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.tipo_medicamento = 'Oftalmológicos');
UPDATE public.product_categories SET nombre = 'Salud Mental'
 WHERE id = 18 AND nombre = 'Ansiolíticos / Sedantes'
   AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.tipo_medicamento = 'Ansiolíticos / Sedantes');

CREATE TABLE IF NOT EXISTS public.producto_categoria_propuestas (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id     integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  categoria_id   integer NOT NULL REFERENCES public.product_categories(id) ON DELETE CASCADE,
  categoria_antes text,
  confianza      numeric CHECK (confianza IS NULL OR confianza BETWEEN 0 AND 1),
  motivo         text CHECK (motivo IS NULL OR length(motivo) <= 300),
  modelo         text,
  estado         text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'aprobada', 'rechazada')),
  revisado_por   uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  revisado_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
-- Una sola propuesta pendiente por producto.
CREATE UNIQUE INDEX IF NOT EXISTS producto_categoria_propuestas_pendiente
  ON public.producto_categoria_propuestas (product_id) WHERE estado = 'pendiente';
CREATE INDEX IF NOT EXISTS producto_categoria_propuestas_product_idx ON public.producto_categoria_propuestas (product_id);
CREATE INDEX IF NOT EXISTS producto_categoria_propuestas_categoria_idx ON public.producto_categoria_propuestas (categoria_id);
CREATE INDEX IF NOT EXISTS producto_categoria_propuestas_revisado_por_idx ON public.producto_categoria_propuestas (revisado_por);
DROP TRIGGER IF EXISTS producto_categoria_propuestas_updated_at ON public.producto_categoria_propuestas;
CREATE TRIGGER producto_categoria_propuestas_updated_at BEFORE UPDATE ON public.producto_categoria_propuestas
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
COMMENT ON TABLE public.producto_categoria_propuestas IS
  'Categoría propuesta por la IA para cada producto (borrador). Sólo se aplica a products.tipo_medicamento al aprobarla. La escribe la función clasificar-categorias (service_role) y la deciden las funciones categoria_propuesta_*.';
ALTER TABLE public.producto_categoria_propuestas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS producto_categoria_propuestas_select ON public.producto_categoria_propuestas;
CREATE POLICY producto_categoria_propuestas_select ON public.producto_categoria_propuestas FOR SELECT TO authenticated
  USING ((SELECT public.auth_can_edit_any(ARRAY['productos_editar_datos'])));
REVOKE ALL ON public.producto_categoria_propuestas FROM anon;

-- La lista para revisar: lo pendiente, con la categoría propuesta y si cambia el canje.
CREATE OR REPLACE FUNCTION public.categoria_propuestas_lista(p_estado text DEFAULT 'pendiente', p_categoria integer DEFAULT NULL,
                                                            p_solo_canje boolean DEFAULT false)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
BEGIN
  IF NOT public.auth_can_edit_any(ARRAY['productos_editar_datos']) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT coalesce(json_agg(t ORDER BY t.cambia_canje DESC, t.confianza NULLS FIRST, t.producto), '[]'::json) FROM (
    SELECT r.id, r.product_id, p.nombre AS producto, p.principio_activo, r.categoria_id, c.nombre AS categoria,
           p.tipo_medicamento AS categoria_actual, r.confianza, r.motivo, r.estado, r.created_at, r.revisado_at,
           (coalesce(ca.canjea_puntos, true) IS DISTINCT FROM c.canjea_puntos) AS cambia_canje,
           c.canjea_puntos AS canjea_despues
      FROM public.producto_categoria_propuestas r
      JOIN public.products p ON p.id = r.product_id
      JOIN public.product_categories c ON c.id = r.categoria_id
      LEFT JOIN public.product_categories ca ON ca.nombre = p.tipo_medicamento
     WHERE (p_estado IS NULL OR r.estado = p_estado)
       AND (p_categoria IS NULL OR r.categoria_id = p_categoria)
       AND (NOT coalesce(p_solo_canje, false) OR coalesce(ca.canjea_puntos, true) IS DISTINCT FROM c.canjea_puntos)
     LIMIT 5000) t);
END $f$;

-- Aprobar o rechazar en bloque. Al aprobar se puede corregir la categoría
-- (`p_categoria`). Lo que cambia el canje necesita `p_confirmar_canje`.
CREATE OR REPLACE FUNCTION public.categoria_propuesta_decidir(p_ids bigint[], p_estado text, p_categoria integer DEFAULT NULL,
                                                             p_confirmar_canje boolean DEFAULT false)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id(); v_n int := 0; v_canje int;
BEGIN
  IF v_emp IS NULL OR NOT public.auth_can_edit_any(ARRAY['productos_editar_datos']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_estado NOT IN ('aprobada', 'rechazada') THEN RAISE EXCEPTION 'Se aprueba o se rechaza.'; END IF;
  IF cardinality(coalesce(p_ids, '{}')) = 0 OR cardinality(p_ids) > 1000 THEN RAISE EXCEPTION 'Elige de 1 a 1000 productos.'; END IF;
  IF p_categoria IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.product_categories WHERE id = p_categoria) THEN
    RAISE EXCEPTION 'Esa categoría no existe.';
  END IF;
  IF p_estado = 'rechazada' THEN
    UPDATE public.producto_categoria_propuestas SET estado = 'rechazada', revisado_por = v_emp, revisado_at = now()
     WHERE id = ANY (p_ids) AND estado = 'pendiente';
    GET DIAGNOSTICS v_n = ROW_COUNT;
  ELSE
    SELECT count(*) INTO v_canje
      FROM public.producto_categoria_propuestas r
      JOIN public.products p ON p.id = r.product_id
      JOIN public.product_categories c ON c.id = coalesce(p_categoria, r.categoria_id)
      LEFT JOIN public.product_categories ca ON ca.nombre = p.tipo_medicamento
     WHERE r.id = ANY (p_ids) AND r.estado = 'pendiente'
       AND coalesce(ca.canjea_puntos, true) IS DISTINCT FROM c.canjea_puntos;
    IF v_canje > 0 AND NOT coalesce(p_confirmar_canje, false) THEN
      RAISE EXCEPTION '% producto(s) cambian si canjean puntos: confírmalo.', v_canje;
    END IF;
    WITH ok AS (
      UPDATE public.producto_categoria_propuestas r
         SET estado = 'aprobada', categoria_id = coalesce(p_categoria, r.categoria_id),
             revisado_por = v_emp, revisado_at = now()
       WHERE r.id = ANY (p_ids) AND r.estado = 'pendiente'
      RETURNING r.product_id, r.categoria_id)
    UPDATE public.products p SET tipo_medicamento = c.nombre
      FROM ok JOIN public.product_categories c ON c.id = ok.categoria_id
     WHERE p.id = ok.product_id AND p.tipo_medicamento IS DISTINCT FROM c.nombre;
    SELECT count(*) INTO v_n FROM public.producto_categoria_propuestas
     WHERE id = ANY (p_ids) AND estado = 'aprobada' AND revisado_por = v_emp AND revisado_at = now();
  END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'CATEGORIA_PROPUESTA_' || upper(p_estado), NULL,
          jsonb_build_object('ids', p_ids, 'categoria', p_categoria, 'n', v_n, 'cambia_canje', v_canje), 'ADMIN_PANEL');
  RETURN json_build_object('decididas', v_n, 'estado', p_estado);
END $f$;

REVOKE EXECUTE ON FUNCTION public.categoria_propuestas_lista(text, integer, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.categoria_propuesta_decidir(bigint[], text, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.categoria_propuestas_lista(text, integer, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.categoria_propuesta_decidir(bigint[], text, integer, boolean) TO authenticated, service_role;
