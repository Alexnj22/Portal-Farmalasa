SET lock_timeout = '5s';
-- Ola de la venta (11): lo que usa la función `clasificar-categorias` (sólo
-- servidor). `categoria_por_clasificar` da los productos activos SIN categoría
-- que todavía no tienen ninguna propuesta (ni pendiente, ni aprobada, ni
-- rechazada: lo rechazado no se vuelve a proponer solo). Los que ya tienen
-- categoría —las 13 recargas incluidas— no se tocan.
-- `categoria_propuestas_guardar` escribe el borrador: sólo categorías que
-- existen, sólo productos sin categoría, y nunca una segunda pendiente.
CREATE OR REPLACE FUNCTION public.categoria_por_clasificar(p_n integer DEFAULT 300)
 RETURNS json LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  SELECT coalesce(json_agg(t), '[]'::json) FROM (
    SELECT p.id, p.nombre, nullif(btrim(p.principio_activo), '') AS principio_activo, l.nombre AS laboratorio
      FROM public.products p
      LEFT JOIN public.laboratorios l ON l.id = p.laboratorio_id
     WHERE p.activo IS DISTINCT FROM false
       AND nullif(btrim(p.tipo_medicamento), '') IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.producto_categoria_propuestas r WHERE r.product_id = p.id)
     ORDER BY p.id
     LIMIT least(greatest(coalesce(p_n, 300), 1), 1000)) t;
$f$;

CREATE OR REPLACE FUNCTION public.categoria_propuestas_guardar(p_propuestas jsonb, p_modelo text)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_n int;
BEGIN
  INSERT INTO public.producto_categoria_propuestas (product_id, categoria_id, categoria_antes, confianza, motivo, modelo)
  SELECT DISTINCT ON (p.id) p.id, c.id, p.tipo_medicamento,
         CASE WHEN (x->>'confianza') ~ '^[0-9.]+$' THEN least(greatest((x->>'confianza')::numeric, 0), 1) END,
         left(nullif(btrim(x->>'motivo'), ''), 300), left(p_modelo, 60)
    FROM jsonb_array_elements(coalesce(p_propuestas, '[]'::jsonb)) x
    JOIN public.products p ON p.id = (x->>'id')::int
    JOIN public.product_categories c ON c.id = (x->>'categoria_id')::int
   WHERE (x->>'id') ~ '^[0-9]+$' AND (x->>'categoria_id') ~ '^[0-9]+$'
     AND nullif(btrim(p.tipo_medicamento), '') IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.producto_categoria_propuestas r WHERE r.product_id = p.id AND r.estado = 'pendiente')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $f$;

REVOKE EXECUTE ON FUNCTION public.categoria_por_clasificar(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.categoria_propuestas_guardar(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.categoria_por_clasificar(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.categoria_propuestas_guardar(jsonb, text) TO service_role;
