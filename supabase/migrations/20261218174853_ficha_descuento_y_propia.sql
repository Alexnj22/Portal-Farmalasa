-- Ficha de producto: dos pedidos de Revisión para la pantalla (2026-12-18).
-- 1. Cada presentación trae `descuento_1` (Público): la pantalla muestra los
--    cinco niveles.
-- 2. Existencia: la sucursal de quien consulta sale SIEMPRE, aunque esté en 0,
--    marcada `propia: true`. Antes se filtraba `cantidad > 0` y «¿hay aquí?»
--    quedaba sin respuesta. Una sucursal sin existencia propia (Administración)
--    no agrega fila.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.ficha_de_producto(p_product integer, p_branch bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_perm   jsonb := public.ficha_permisos();
  v_erp    integer;
  v_costos jsonb;
  v_cab    json;
  v_precio json;
  v_exis   json;
BEGIN
  SELECT json_build_object(
           'id', p.id, 'nombre', p.nombre, 'codigo_barras', p.codigo_barras, 'laboratorio', l.nombre,
           'foto_url', p.foto_url, 'es_antibiotico', coalesce(p.es_antibiotico, false),
           'requiere_receta', coalesce(p.requiere_receta, false), 'regulado', coalesce(p.regulado, false),
           'perecedero', coalesce(p.perecedero, false),
           'principio_activo', coalesce(
             (SELECT string_agg(btrim(a.nombre || coalesce(' ' || nullif(btrim(a.concentracion), ''), '')), ' + '
                                ORDER BY a.orden NULLS LAST, a.id)
                FROM public.product_active_principles a WHERE a.product_id = p.id),
             nullif(btrim(p.principio_activo), '')))
    INTO v_cab
    FROM public.products p LEFT JOIN public.laboratorios l ON l.id = p.laboratorio_id
   WHERE p.id = p_product;
  IF v_cab IS NULL THEN RETURN NULL; END IF;

  SELECT m.erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map m WHERE m.branch_id = p_branch;

  IF (v_perm->>'precios')::boolean THEN
    v_costos := public.ficha_costos_de_presentaciones(p_product);
    -- `repetida`: el catálogo tiene OTRA presentación activa del mismo tipo y
    -- factor (791 productos el 2026-12-18). No se esconde ninguna: no hay dato
    -- que diga cuál cobra la caja. Van con su id para distinguirlas.
    -- Los cinco niveles: vineta, descuento_1 (Público), vip, clinica, mayoreo.
    SELECT coalesce(json_agg(json_build_object(
             'id_presentacion', x.id_presentacion, 'descripcion', x.descripcion, 'repetida', x.iguales > 1,
             'presentacion', x.presentacion, 'factor', x.factor,
             'vineta', x.vineta, 'descuento_1', x.descuento_1, 'vip', x.vip, 'clinica', x.clinica, 'mayoreo', x.mayoreo,
             'costo', x.costo,
             'margen_pct', CASE WHEN x.costo > 0 AND x.vineta > 0 THEN round((x.vineta - x.costo) / x.vineta * 100, 1) END)
           ORDER BY x.factor, x.id_presentacion), '[]'::json)
      INTO v_precio
      FROM (SELECT pp.id_presentacion, pp.descripcion, coalesce(pr.tipo, pp.descripcion) presentacion,
                   coalesce(pp.factor, 1) factor, pp.vineta, pp.descuento_1, pp.vip, pp.clinica, pp.mayoreo,
                   (v_costos->>pp.id_presentacion::text)::numeric costo,
                   count(*) OVER (PARTITION BY coalesce(pr.tipo, pp.descripcion), coalesce(pp.factor, 1)) iguales
              FROM public.product_precios pp
              LEFT JOIN public.presentaciones pr ON pr.id = pp.id_presentacion
             WHERE pp.product_id = p_product AND pp.activo AND pp.vineta > 0) x;
  END IF;

  IF (v_perm->>'existencia')::boolean THEN
    -- La sucursal de quien consulta sale SIEMPRE, aunque esté en 0
    -- (`propia: true`): «¿hay aquí?» necesita una respuesta, también «no».
    SELECT coalesce(json_agg(json_build_object(
             'branch_id', s.branch_id, 'sucursal', s.sucursal, 'es_bodega', s.es_bodega,
             'existencia', s.existencia, 'lotes', s.lotes, 'propia', coalesce(s.erp_sucursal_id = v_erp, false))
           ORDER BY (s.erp_sucursal_id = v_erp) DESC NULLS LAST, s.es_bodega, s.sucursal), '[]'::json)
      INTO v_exis
      FROM (
        SELECT m.erp_sucursal_id, m.branch_id, coalesce(b.name, m.nombre) sucursal, coalesce(m.es_bodega, false) es_bodega,
               coalesce(e.existencia, 0) existencia, coalesce(e.lotes, '[]'::json) lotes
          FROM public.erp_sucursal_map m
          LEFT JOIN public.branches b ON b.id = m.branch_id
          LEFT JOIN (
            SELECT i.erp_sucursal_id, sum(i.cantidad)::int existencia,
                   json_agg(json_build_object('lote', i.lote, 'vence', i.fecha_vencimiento, 'existencia', i.cantidad)
                            ORDER BY i.fecha_vencimiento NULLS LAST, i.lote) lotes
              FROM public.inventory i
             WHERE i.erp_product_id = p_product AND NOT coalesce(i.is_vencidos, false) AND i.cantidad > 0
             GROUP BY 1
          ) e ON e.erp_sucursal_id = m.erp_sucursal_id
         WHERE e.erp_sucursal_id IS NOT NULL OR m.erp_sucursal_id = v_erp
      ) s;
  END IF;

  RETURN json_build_object(
    'secciones', (SELECT coalesce(json_agg(s ORDER BY o), '[]'::json)
                    FROM unnest(ARRAY['precios', 'existencia', 'ventas', 'minmax', 'compras', 'para-vender', 'datos'])
                         WITH ORDINALITY x(s, o)
                   WHERE (v_perm->>s)::boolean),
    'cabeza', v_cab,
    'precios', json_build_object('permitido', (v_perm->>'precios')::boolean, 'datos', v_precio),
    'existencia', json_build_object('permitido', (v_perm->>'existencia')::boolean, 'datos', v_exis));
END $function$;
