SET lock_timeout = '5s';
-- Ola de la venta (11, usuario 2026-12-11): venta cruzada para lo que lleva la
-- venta, de dos fuentes más las promociones:
--   · `juntos`: lo que se compra junto en ventas reales. Las últimas 2,000
--     facturas válidas de la red que llevan alguno de los productos (el índice
--     (erp_product_id, invoice_id) las da en orden y acota el trabajo), y lo
--     que salió con ellos, por cuántas facturas lo llevaron.
--   · `categoria`: lo que más vende la sucursal en los últimos 30 días dentro
--     de la misma categoría (`products.tipo_medicamento`, la misma que decide
--     el canje de puntos).
--   · `promociones`: las reglas de Promociones vigentes (combo, 2x1, regalo)
--     donde el producto es el que se compra o el que se pide, y los productos
--     de una promoción abierta y vigente.
-- Sólo se sugiere lo que tiene existencia en la sucursal y no va ya en la venta.
CREATE OR REPLACE FUNCTION public.preventa_venta_cruzada(p_branch bigint, p_productos integer[])
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_erp int; v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date; v_ids int[];
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  v_ids := (SELECT array_agg(DISTINCT x) FROM unnest(coalesce(p_productos, '{}')) x WHERE x > 0);
  IF v_ids IS NULL OR cardinality(v_ids) > 30 THEN
    RETURN json_build_object('juntos', '[]'::json, 'categoria', '[]'::json, 'promociones', '[]'::json);
  END IF;
  SELECT erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map WHERE branch_id = p_branch AND NOT es_bodega;

  RETURN (
  WITH exist AS MATERIALIZED (
    SELECT i.erp_product_id AS id, sum(i.cantidad) AS existencia
      FROM public.inventory i
     WHERE i.erp_sucursal_id = v_erp AND i.cantidad > 0 AND NOT coalesce(i.is_vencidos, false)
     GROUP BY 1
  ),
  facturas AS MATERIALIZED (
    SELECT DISTINCT f.invoice_id FROM (
      SELECT ii.invoice_id FROM unnest(v_ids) pid
       CROSS JOIN LATERAL (SELECT s.invoice_id FROM public.sales_invoice_items s
                            WHERE s.erp_product_id = pid ORDER BY s.invoice_id DESC LIMIT 2000) ii
    ) f
    JOIN public.sales_invoices si ON si.id = f.invoice_id AND public.venta_valida(si.estado)
  ),
  juntos AS (
    SELECT s.erp_product_id AS id, count(DISTINCT s.invoice_id) AS veces
      FROM facturas f JOIN public.sales_invoice_items s ON s.invoice_id = f.invoice_id
     WHERE s.erp_product_id > 0 AND s.erp_product_id <> ALL (v_ids)
     GROUP BY 1
    HAVING count(DISTINCT s.invoice_id) >= 3
  ),
  cats AS (
    SELECT DISTINCT p.tipo_medicamento AS cat FROM public.products p
     WHERE p.id = ANY (v_ids) AND nullif(btrim(p.tipo_medicamento), '') IS NOT NULL
  ),
  categoria AS (
    SELECT s.erp_product_id AS id, sum(s.cantidad) AS vendido
      FROM public.sales_invoices si
      JOIN public.sales_invoice_items s ON s.invoice_id = si.id
      JOIN public.products p ON p.id = s.erp_product_id
     WHERE si.branch_id = p_branch AND si.fecha >= v_hoy - 30 AND public.venta_valida(si.estado)
       AND p.tipo_medicamento IN (SELECT cat FROM cats)
       AND s.erp_product_id <> ALL (v_ids)
     GROUP BY 1
  ),
  ficha AS (
    SELECT p.id, p.nombre, p.foto_url AS foto, p.tipo_medicamento AS categoria,
           (coalesce(p.es_antibiotico, false) OR coalesce(p.requiere_receta, false)) AS bajo_receta, e.existencia,
           (SELECT round(pp.vineta, 2) FROM public.product_precios pp
             WHERE pp.product_id = p.id AND pp.activo AND pp.vineta > 0
             ORDER BY coalesce(pp.factor, 1), pp.vineta DESC LIMIT 1) AS precio
      FROM public.products p JOIN exist e ON e.id = p.id
     WHERE p.activo IS DISTINCT FROM false AND NOT coalesce(p.oculto_en_ventas, false)
  )
  SELECT json_build_object(
    'juntos', (SELECT coalesce(json_agg(t ORDER BY t.veces DESC, t.id), '[]'::json) FROM (
                 SELECT f.*, j.veces FROM juntos j JOIN ficha f ON f.id = j.id ORDER BY j.veces DESC, j.id LIMIT 12) t),
    'categoria', (SELECT coalesce(json_agg(t ORDER BY t.vendido DESC, t.id), '[]'::json) FROM (
                 SELECT f.*, c.vendido FROM categoria c JOIN ficha f ON f.id = c.id
                  WHERE c.id NOT IN (SELECT id FROM juntos) ORDER BY c.vendido DESC, c.id LIMIT 12) t),
    'promociones', (SELECT coalesce(json_agg(t ORDER BY t.product_id, t.promocion), '[]'::json) FROM (
                 SELECT r.product_id, pr.nombre AS promocion, r.tipo, r.precio, r.por_unidad,
                        r.requiere_product_id, rq.nombre AS requiere, r.inicio, r.fin,
                        (r.product_id = ANY (v_ids)) AS en_la_venta
                   FROM public.promocion_reglas r
                   JOIN public.promociones pr ON pr.id = r.promocion_id AND pr.estado = 'activa'
                   LEFT JOIN public.products rq ON rq.id = r.requiere_product_id
                  WHERE r.activa AND v_hoy BETWEEN coalesce(r.inicio, v_hoy) AND coalesce(r.fin, v_hoy)
                    AND (r.product_id = ANY (v_ids) OR r.requiere_product_id = ANY (v_ids))
                 UNION ALL
                 SELECT g.erp_product_id, pr.nombre, 'promocion', NULL, NULL, NULL, NULL, g.inicio, g.fin, true
                   FROM public.promocion_renglon g
                   JOIN public.promociones pr ON pr.id = g.promocion_id AND pr.estado = 'activa'
                  WHERE g.estado = 'abierto' AND v_hoy BETWEEN g.inicio AND g.fin AND g.erp_product_id = ANY (v_ids)) t)
  ));
END $f$;
REVOKE EXECUTE ON FUNCTION public.preventa_venta_cruzada(bigint, integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preventa_venta_cruzada(bigint, integer[]) TO authenticated, service_role;
