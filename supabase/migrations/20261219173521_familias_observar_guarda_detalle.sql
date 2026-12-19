-- Familias en modo observar: blindaje pedido por Revisión (2026-12-19). El
-- factor de respaldo de `familia_pedido_observar` se leía del texto del detalle
-- con un cast directo: un detalle raro («x caja») haría fallar la consulta. Ahora
-- sólo se convierte si es un número. Lo demás, idéntico a 20261219172040.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.familia_pedido_observar(p_sucursal_ids integer[] DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_suc int[];
  v_prev jsonb;
BEGIN
  IF NOT coalesce((SELECT public.auth_has_module_permission('productos', 'can_view')), false)
     AND coalesce(current_setting('request.jwt.claims', true)::json ->> 'role', '') <> 'service_role' THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.familias WHERE estado = 'confirmada') THEN
    RETURN json_build_object('modo', (SELECT modo FROM public.familias_config LIMIT 1), 'familias', '[]'::json);
  END IF;

  v_suc := coalesce(p_sucursal_ids,
                    (SELECT array_agg(erp_sucursal_id ORDER BY erp_sucursal_id) FROM public.erp_sucursal_map WHERE NOT es_bodega));
  -- El pedido de hoy, tal cual: reparte la bodega mirando a todas las sucursales.
  v_prev := public.get_pedido_preview(
              (SELECT array_agg(erp_sucursal_id) FROM public.erp_sucursal_map WHERE NOT es_bodega), v_suc);

  RETURN (
    WITH miembros AS (
      SELECT pf.familia_id, pf.product_id, pf.unidades_base, p.nombre
        FROM public.producto_familia pf
        JOIN public.familias f ON f.id = pf.familia_id AND f.estado = 'confirmada'
        JOIN public.products p ON p.id = pf.product_id
    ), existencia AS (
      SELECT i.erp_sucursal_id, i.erp_product_id,
             -- El factor de respaldo sale del texto («… x 16»): sólo se convierte
             -- si es un número, para que un detalle raro no tumbe la consulta.
             sum(i.cantidad::numeric * coalesce(vf.factor,
                 CASE WHEN btrim(split_part(lower(coalesce(i.detalle, '')), 'x', 2)) ~ '^[0-9]+(\.[0-9]+)?$'
                      THEN btrim(split_part(lower(coalesce(i.detalle, '')), 'x', 2))::numeric END, 1))
               FILTER (WHERE NOT i.is_vencidos) AS unidades
        FROM public.inventory i
        LEFT JOIN public.mv_product_factor vf ON vf.product_id = i.erp_product_id AND vf.pres_key = upper(trim(i.presentacion))
       WHERE i.erp_sucursal_id = ANY (v_suc)
         AND i.erp_product_id IN (SELECT product_id FROM miembros)
       GROUP BY 1, 2
    ), hoy AS (
      SELECT (x->>'erp_sucursal_id')::int AS erp_sucursal_id, (x->>'erp_product_id')::int AS erp_product_id,
             sum((x->>'cantidad_asignada')::numeric * (x->>'factor')::numeric) AS unidades
        FROM jsonb_array_elements(coalesce(v_prev, '[]'::jsonb)) x
       WHERE (x->>'erp_product_id')::int IN (SELECT product_id FROM miembros)
       GROUP BY 1, 2
    ), por_suc AS (
      SELECT m.familia_id, s.erp_sucursal_id,
             sum(coalesce(e.unidades, 0) * m.unidades_base) AS existencia_base,
             sum(coalesce(h.unidades, 0) * m.unidades_base) AS pedido_hoy_base,
             json_agg(json_build_object(
               'product_id', m.product_id, 'nombre', m.nombre, 'unidades_base', m.unidades_base,
               'existencia', coalesce(e.unidades, 0), 'pedido_hoy', coalesce(h.unidades, 0)) ORDER BY m.product_id) AS empaques
        FROM miembros m
        CROSS JOIN unnest(v_suc) s(erp_sucursal_id)
        LEFT JOIN existencia e ON e.erp_sucursal_id = s.erp_sucursal_id AND e.erp_product_id = m.product_id
        LEFT JOIN hoy h ON h.erp_sucursal_id = s.erp_sucursal_id AND h.erp_product_id = m.product_id
       GROUP BY m.familia_id, s.erp_sucursal_id
    )
    SELECT json_build_object(
      'modo', (SELECT modo FROM public.familias_config LIMIT 1),
      'familias', coalesce(json_agg(json_build_object(
          'familia_id', f.id, 'nombre', f.nombre, 'unidad_base', f.unidad_base,
          'erp_sucursal_id', ps.erp_sucursal_id,
          'existencia_base', ps.existencia_base,
          'min_base', mm.min_base, 'max_base', mm.max_base, 'velocidad_base', mm.velocidad_base,
          'pediria_base', greatest(0, coalesce(mm.max_base, 0) - floor(ps.existencia_base)),
          'pedido_hoy_base', ps.pedido_hoy_base,
          'empaques', ps.empaques) ORDER BY f.nombre, ps.erp_sucursal_id), '[]'::json))
      FROM por_suc ps
      JOIN public.familias f ON f.id = ps.familia_id
      LEFT JOIN public.familia_minmax mm ON mm.familia_id = ps.familia_id AND mm.erp_sucursal_id = ps.erp_sucursal_id
  );
END $function$;