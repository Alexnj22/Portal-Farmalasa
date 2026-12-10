SET lock_timeout = '5s';
-- Salvi: la consulta de un producto (2026-12-10). «¿Hay X?», «¿cuánto cuesta
-- Y?», «¿dónde hay Z?» son las preguntas más comunes en una sucursal, y la
-- respuesta es un dato, no un texto: la arma la base y la IA no la toca (ni
-- la escribe ni la ve), así que no hay segunda llamada ni números inventados.
-- Hasta 3 productos de la regla única de búsqueda (`busqueda_productos`), con
-- el precio de viñeta por unidad y las unidades disponibles por sucursal
-- (`app_existencias_netas`: existencia menos lo apartado), la de quien
-- pregunta primero. DEFINER porque las dos funciones de la app no son de
-- `authenticated`. La llama `saly-ayuda` con la sesión de la persona; ve el
-- dato quien ya lo ve en el portal: Inventario, o en Inicio el buscador de
-- existencias o la consulta de precios (el personal de sucursal).

CREATE OR REPLACE FUNCTION public.salvi_producto_json(p_q text)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE
  v_ids int[];
  v_mia bigint;
BEGIN
  IF length(btrim(coalesce(p_q, ''))) < 3 THEN RETURN '[]'::json; END IF;
  IF NOT ((SELECT public.auth_has_module_permission('inventario', 'can_view'))
       OR (SELECT public.auth_has_module_permission('dash_inv_search', 'can_view'))
       OR (SELECT public.auth_has_module_permission('dash_consulta_precios', 'can_view'))) THEN RETURN '[]'::json; END IF;
  SELECT array_agg(b.id ORDER BY b.puntaje DESC) INTO v_ids
    FROM (SELECT * FROM public.busqueda_productos(p_q, false, false, true, false) ORDER BY puntaje DESC LIMIT 3) b;
  IF v_ids IS NULL THEN RETURN '[]'::json; END IF;
  SELECT e.branch_id INTO v_mia FROM public.employees e WHERE e.id = (SELECT public.auth_employee_id());
  RETURN (
    WITH ex AS (
      SELECT (x->>'product_id')::int AS product_id, (x->>'branch_id')::bigint AS branch_id,
             (x->>'disponibles')::numeric AS disponibles
        FROM json_array_elements(public.app_existencias_netas(v_ids)) x
    ), pr AS (
      SELECT (x->>'product_id')::int AS product_id, (x->>'vineta')::numeric AS vineta, (x->>'vip')::numeric AS vip
        FROM json_array_elements(public.app_precios_para_cobro(v_ids)) x
       WHERE (x->>'factor')::int = 1
    )
    SELECT coalesce(json_agg(json_build_object(
        'product_id', p.id, 'nombre', p.nombre,
        'precio', (SELECT pr.vineta FROM pr WHERE pr.product_id = p.id LIMIT 1),
        'aqui', (SELECT coalesce(sum(ex.disponibles), 0) FROM ex WHERE ex.product_id = p.id AND ex.branch_id = v_mia),
        'red', (SELECT coalesce(sum(ex.disponibles), 0) FROM ex WHERE ex.product_id = p.id),
        'donde', (SELECT coalesce(json_agg(json_build_object('sucursal', b.name, 'unidades', ex.disponibles)
                    ORDER BY (ex.branch_id = v_mia) DESC, ex.disponibles DESC), '[]'::json)
                    FROM ex JOIN public.branches b ON b.id = ex.branch_id
                   WHERE ex.product_id = p.id AND ex.disponibles > 0))
      ORDER BY array_position(v_ids, p.id)), '[]'::json)
    FROM public.products p WHERE p.id = ANY (v_ids)
  );
END $$;
REVOKE EXECUTE ON FUNCTION public.salvi_producto_json(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salvi_producto_json(text) TO authenticated, service_role;
