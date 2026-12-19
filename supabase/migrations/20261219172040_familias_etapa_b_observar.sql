-- Familias, etapa B en modo OBSERVAR (2026-12-19).
--
-- Decisión de diseño: en `observar` el pedido NO cambia, y la forma más segura
-- de garantizarlo es no tocar `calculate_stock_params` ni `get_pedido_preview`.
-- Esta etapa agrega dos piezas al lado:
--
--  · `familia_recalcular_minmax(p_familia)`: el Mín/Máx de cada familia
--    confirmada por sucursal, en UNIDADES BASE, con la MISMA fórmula
--    (`MIN = floor(v × reorder_days)`, `MAX = ceil(v × cycle_days)`, días de
--    `stock_config`). La velocidad de la familia es la suma de la velocidad YA
--    LIMPIA de cada empaque (`product_stock_params.daily_velocity`, sin mayoreo
--    ni días sin existencia) × sus unidades base: no se repite la limpieza.
--    Los Mín/Máx manuales de los empaques no se suman todavía (etapa C).
--  · `familia_pedido_observar(p_sucursal_ids)`: por familia y sucursal, la
--    existencia en unidades base, el Máx de la familia, lo que la familia
--    pediría, y lo que el pedido de hoy (`get_pedido_preview`, sin tocar) le
--    asigna a sus empaques. Sólo lectura.
--
-- El paso a `exigir` (que el pedido use la familia) es la etapa C: la rama en
-- las dos funciones, juntas, con su prueba.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.familia_recalcular_minmax(p_familia bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  cfg public.stock_config;
  v_escritas int; v_borradas int;
BEGIN
  SELECT * INTO cfg FROM public.stock_config ORDER BY id LIMIT 1;

  WITH calc AS (
    SELECT pf.familia_id, sm.erp_sucursal_id,
           sum(coalesce(psp.daily_velocity, 0) * pf.unidades_base) AS v
      FROM public.producto_familia pf
      JOIN public.familias f ON f.id = pf.familia_id AND f.estado = 'confirmada'
      JOIN public.products p ON p.id = pf.product_id AND p.activo
      CROSS JOIN public.erp_sucursal_map sm
      LEFT JOIN public.product_stock_params psp
             ON psp.erp_product_id = pf.product_id AND psp.erp_sucursal_id = sm.erp_sucursal_id
     WHERE NOT sm.es_bodega
       AND (p_familia IS NULL OR pf.familia_id = p_familia)
     GROUP BY pf.familia_id, sm.erp_sucursal_id
  ), fila AS (
    SELECT familia_id, erp_sucursal_id, round(v, 4) AS v,
           floor(v * (cfg.reorder_x_days + coalesce(cfg.buffer_x_days, 0)))::numeric AS min_base,
           ceil(v * cfg.cycle_days)::numeric AS max_base
      FROM calc
  ), up AS (
    INSERT INTO public.familia_minmax AS m (familia_id, erp_sucursal_id, min_base, max_base, velocidad_base, calculado_at)
    SELECT familia_id, erp_sucursal_id, min_base, max_base, v, now() FROM fila
    ON CONFLICT (familia_id, erp_sucursal_id) DO UPDATE
       SET min_base = EXCLUDED.min_base, max_base = EXCLUDED.max_base,
           velocidad_base = EXCLUDED.velocidad_base, calculado_at = now()
     WHERE (m.min_base, m.max_base, m.velocidad_base)
           IS DISTINCT FROM (EXCLUDED.min_base, EXCLUDED.max_base, EXCLUDED.velocidad_base)
    RETURNING 1
  )
  SELECT count(*) INTO v_escritas FROM up;

  -- Lo de una familia que ya no está confirmada (pausada o sin empaques) sale.
  WITH b AS (
    DELETE FROM public.familia_minmax m
     WHERE (p_familia IS NULL OR m.familia_id = p_familia)
       AND NOT EXISTS (SELECT 1 FROM public.familias f
                        JOIN public.producto_familia pf ON pf.familia_id = f.id
                       WHERE f.id = m.familia_id AND f.estado = 'confirmada')
    RETURNING 1)
  SELECT count(*) INTO v_borradas FROM b;

  RETURN json_build_object('escritas', v_escritas, 'borradas', v_borradas);
END $function$;

REVOKE EXECUTE ON FUNCTION public.familia_recalcular_minmax(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.familia_recalcular_minmax(bigint) TO service_role;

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
             sum(i.cantidad::numeric * coalesce(vf.factor,
                 nullif(split_part(lower(coalesce(i.detalle, '')), 'x', 2), '')::numeric, 1))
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

REVOKE EXECUTE ON FUNCTION public.familia_pedido_observar(integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.familia_pedido_observar(integer[]) TO authenticated, service_role;

-- Se recalcula sola cada 15 minutos: una familia recién confirmada tiene su
-- Mín/Máx sin esperar al día 1, y la velocidad de los empaques que cambió en un
-- recálculo se refleja. Sólo la base propia (decenas de filas).
SELECT cron.schedule('familias-recalcular-minmax', '*/15 * * * *', $$SELECT public.familia_recalcular_minmax()$$);