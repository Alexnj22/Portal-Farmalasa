-- Una sesión del portal no admite un DELETE sin WHERE, ni sobre una tabla
-- temporal: el recálculo fallaba al ligar un producto. Sólo cambia esa línea.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.historico_recalcular(p_branch bigint, p_productos integer[] DEFAULT NULL, p_historicos bigint[] DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $f$
DECLARE v_hoy date; v_desde date; v_referencias int[]; v_todo boolean := p_productos IS NULL AND p_historicos IS NULL; n int;
BEGIN
  SELECT ultima_venta, ultima_venta - 180, referencias INTO v_hoy, v_desde, v_referencias
    FROM historico_sucursal WHERE branch_id = p_branch FOR UPDATE;
  IF v_hoy IS NULL THEN RETURN 0; END IF;

  CREATE TEMP TABLE IF NOT EXISTS _historico_calc (
    product_id int, producto_id bigint, origen text, dias int, velocidad double precision, unidades double precision,
    venta numeric, agotado boolean, mn int, mx int, referencia int, sucursales int) ON COMMIT DROP;
  DELETE FROM pg_temp._historico_calc WHERE true;

  INSERT INTO pg_temp._historico_calc
  WITH pp AS (
    SELECT p.id, p.agotado,
           CASE WHEN p.estado IN ('segura', 'probable', 'equivalente') THEN p.product_id END AS producto,
           CASE WHEN p.estado IN ('segura', 'probable', 'equivalente') AND p.product_id IS NOT NULL THEN p.factor ELSE 1 END AS k
      FROM historico_productos p
     WHERE p.branch_id = p_branch
  ), g AS (
    -- Se agrupa por el producto del catálogo; sin él, por el del histórico en negativo.
    SELECT id, k, agotado, coalesce(producto, -id) AS gk
      FROM pp WHERE v_todo OR producto = ANY (p_productos) OR (producto IS NULL AND id = ANY (p_historicos))
  ), l AS (
    SELECT g.gk, g.id, g.agotado, v.fecha, x.cantidad * x.multiplicador * g.k AS q, x.monto,
           v.fecha > v_desde AND x.cantidad > 0 AS cuenta
      FROM g JOIN historico_venta_lineas x ON x.producto_id = g.id JOIN historico_ventas v ON v.id = x.venta_id
  ), con_venta AS (
    SELECT id FROM l WHERE cuenta GROUP BY id
  ), grupo AS (
    SELECT gk, min(fecha) AS primera, max(fecha) AS ultima, bool_and(agotado) AS agotado,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY q) FILTER (WHERE cuenta) AS md,
           sum(monto) FILTER (WHERE cuenta) AS venta
      FROM l WHERE id IN (SELECT id FROM con_venta) GROUP BY 1
  ), dia AS (
    SELECT l.gk, l.fecha, sum(l.q) AS q
      FROM l JOIN grupo g USING (gk)
     WHERE l.cuenta AND l.q < greatest(g.md * 15, g.md + 1)
     GROUP BY 1, 2
  ), tope AS (
    SELECT gk, percentile_cont(0.92) WITHIN GROUP (ORDER BY q) AS cap FROM dia GROUP BY 1
  ), suma AS (
    SELECT gk, count(*)::int AS dias, sum(d.q) AS u, sum(least(d.q, t.cap)) AS w
      FROM dia d JOIN tope t USING (gk)
     GROUP BY 1
  ), ritmo AS (
    SELECT gk, g.venta, s.dias, s.u, s.w, g.agotado AND v_hoy - g.ultima > 7 AS ago, v_hoy - g.ultima AS sin,
           least(180, greatest(30, v_hoy - greatest(least(g.primera, v_hoy), v_desde) + 1)) AS periodo
      FROM grupo g JOIN suma s USING (gk)
  ), vel AS (
    SELECT *, CASE WHEN ago THEN least(1.5 * (w / periodo), w / greatest(30, periodo - sin)) ELSE w / periodo END AS v FROM ritmo
  ), mn AS (
    SELECT *, CASE WHEN dias >= 3 THEN greatest(floor(v * 15), CASE WHEN ceil(v * 25) > 1 THEN 1 ELSE 0 END)::int END AS m FROM vel
  )
  SELECT CASE WHEN gk > 0 THEN gk END, CASE WHEN gk < 0 THEN -gk END, 'ventas', dias, v, u, round(venta::numeric, 2), ago, m,
         CASE WHEN m IS NOT NULL THEN greatest(ceil(v * 25)::int, m + 1, 1) END
    FROM mn;

  -- Lo que sólo tienen las sucursales de referencia. Gana la primera de la lista.
  INSERT INTO pg_temp._historico_calc (product_id, origen, velocidad, unidades, venta, agotado, mn, mx, referencia, sucursales)
  SELECT DISTINCT ON (s.erp_product_id)
         s.erp_product_id, 'referencia', s.daily_velocity, s.units_sold_6m, s.revenue_6m, false, s.min_units, s.max_units, s.erp_sucursal_id, k.n
    FROM product_stock_params s JOIN products p ON p.id = s.erp_product_id
    JOIN (SELECT erp_product_id, count(*)::int AS n FROM product_stock_params WHERE abc_class IN ('A', 'B') GROUP BY 1) k ON k.erp_product_id = s.erp_product_id
   WHERE s.erp_sucursal_id = ANY (v_referencias) AND (s.erp_sucursal_id = v_referencias[1] OR k.n >= 4) AND s.abc_class IN ('A', 'B') AND s.max_units > 0 AND NOT coalesce(s.is_hidden, false)
     AND p.activo AND NOT coalesce(p.oculto_en_ventas, false)
     AND (v_todo OR s.erp_product_id = ANY (p_productos))
     AND NOT EXISTS (SELECT 1 FROM pg_temp._historico_calc c WHERE c.product_id = s.erp_product_id)
     AND NOT EXISTS (SELECT 1 FROM historico_productos q WHERE q.branch_id = p_branch AND q.product_id = s.erp_product_id
                       AND (q.estado IN ('segura', 'probable', 'equivalente') OR q.parecido >= 0.6))
   ORDER BY s.erp_product_id, array_position(v_referencias, s.erp_sucursal_id);

  -- Lo que alguien ya corrigió se queda, aunque la propuesta desaparezca.
  DELETE FROM historico_minmax m
   WHERE m.branch_id = p_branch AND m.max_corregido IS NULL
     AND (v_todo OR m.product_id = ANY (p_productos) OR m.producto_id = ANY (p_historicos))
     AND NOT EXISTS (SELECT 1 FROM pg_temp._historico_calc c WHERE coalesce(c.product_id, -c.producto_id) = coalesce(m.product_id, -m.producto_id));
  UPDATE historico_minmax m
     SET origen = 'persona', referencia_erp_id = NULL, sucursales = NULL, dias = NULL, velocidad = NULL, unidades = NULL, venta = NULL, agotado = false, min_calc = NULL, max_calc = NULL, updated_at = now()
   WHERE m.branch_id = p_branch AND m.max_corregido IS NOT NULL AND m.origen <> 'persona'
     AND (v_todo OR m.product_id = ANY (p_productos) OR m.producto_id = ANY (p_historicos))
     AND NOT EXISTS (SELECT 1 FROM pg_temp._historico_calc c WHERE coalesce(c.product_id, -c.producto_id) = coalesce(m.product_id, -m.producto_id));

  UPDATE historico_minmax m
     SET origen = c.origen, dias = c.dias, velocidad = c.velocidad, unidades = c.unidades, venta = c.venta,
         agotado = c.agotado, min_calc = c.mn, max_calc = c.mx, referencia_erp_id = c.referencia, sucursales = c.sucursales, updated_at = now()
    FROM pg_temp._historico_calc c
   WHERE m.branch_id = p_branch AND coalesce(m.product_id, -m.producto_id) = coalesce(c.product_id, -c.producto_id)
     AND (m.origen, m.dias, m.velocidad, m.unidades, m.venta, m.agotado, m.min_calc, m.max_calc, m.referencia_erp_id, m.sucursales)
         IS DISTINCT FROM (c.origen, c.dias, c.velocidad, c.unidades, c.venta, c.agotado, c.mn, c.mx, c.referencia, c.sucursales);
  INSERT INTO historico_minmax (branch_id, product_id, producto_id, origen, dias, velocidad, unidades, venta, agotado, min_calc, max_calc, referencia_erp_id, sucursales)
  SELECT p_branch, c.product_id, c.producto_id, c.origen, c.dias, c.velocidad, c.unidades, c.venta, c.agotado, c.mn, c.mx, c.referencia, c.sucursales
    FROM pg_temp._historico_calc c
   WHERE NOT EXISTS (SELECT 1 FROM historico_minmax m WHERE m.branch_id = p_branch AND coalesce(m.product_id, -m.producto_id) = coalesce(c.product_id, -c.producto_id));
  SELECT count(*) INTO n FROM pg_temp._historico_calc;
  RETURN n;
END $f$;
