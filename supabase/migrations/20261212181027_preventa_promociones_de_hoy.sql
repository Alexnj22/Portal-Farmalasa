SET lock_timeout = '5s';
-- Ola de la venta (11), pedido del usuario (2026-12-12): las promociones
-- activas en la venta, de dos formas: la tira «En promoción hoy» y la marca en
-- el buscador. Una sola lectura para las dos, y el texto corto se arma en UN
-- sitio (`promocion_texto_corto`), que también usa la etiqueta de la fila
-- (`preventa_venta_cruzada`.promociones).
--
-- Cada promoción sale por los dos lados cuando tiene dos productos: en un
-- combo o un regalo se ofrece tanto lo que se compra como lo que se lleva.

-- El texto corto de una promoción, desde el lado del producto que se muestra.
-- p_lado: 'producto' (el product_id de la regla) o 'requiere' (el que se
-- compra para llevarse el otro).
CREATE OR REPLACE FUNCTION public.promocion_texto_corto(
  p_tipo text, p_precio numeric, p_por_unidad numeric, p_otro text, p_promocion text, p_lado text DEFAULT 'producto')
 RETURNS text LANGUAGE sql IMMUTABLE
 SET search_path = public, extensions AS $f$
  SELECT CASE
    WHEN p_tipo = 'precio_2x1' AND p_precio IS NOT NULL THEN '2x1 $' || to_char(p_precio, 'FM999990.00')
    WHEN p_tipo = 'precio_2x1' THEN '2x1'
    WHEN p_tipo = 'combo' THEN 'Combo con '
         || CASE WHEN coalesce(p_por_unidad, 1) > 1 AND p_lado = 'producto' THEN to_char(p_por_unidad, 'FM999990') || ' ' ELSE '' END
         || coalesce(p_otro, 'otro producto')
    WHEN p_tipo = 'regalo' AND p_lado = 'requiere' THEN 'Llévate ' || coalesce(p_otro, 'un regalo')
    WHEN p_tipo = 'regalo' THEN 'Regalo con ' || coalesce(p_otro, 'otra compra')
    -- Promoción por producto sin regla: el nombre sin el «PROMOCIÓN» del principio.
    ELSE initcap(btrim(regexp_replace(coalesce(p_promocion, 'Promoción'), '^\s*PROMOCI[OÓ]N(ES)?\s*', '', 'i')))
  END;
$f$;
REVOKE EXECUTE ON FUNCTION public.promocion_texto_corto(text, numeric, numeric, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promocion_texto_corto(text, numeric, numeric, text, text, text) TO authenticated, service_role;

-- Las promociones de hoy en la sucursal.
--   p_productos NULL   → la tira: sólo con existencia en la sucursal, por lo
--                        que más se vendió ahí en 30 días.
--   p_productos (≤200) → el buscador: esos productos, haya o no existencia.
-- Una fila por producto y promoción.
CREATE OR REPLACE FUNCTION public.preventa_promociones(p_branch bigint, p_productos integer[] DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $function$
DECLARE v_erp int; v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date; v_ids int[];
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_productos IS NOT NULL THEN
    v_ids := (SELECT coalesce(array_agg(DISTINCT x), '{}') FROM unnest(p_productos) x WHERE x > 0);
    IF cardinality(v_ids) > 200 THEN RAISE EXCEPTION 'Se consultan como máximo 200 productos.'; END IF;
    IF cardinality(v_ids) = 0 THEN RETURN '[]'::json; END IF;
  END IF;
  SELECT erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map WHERE branch_id = p_branch AND NOT es_bodega;

  RETURN (
  WITH promo AS MATERIALIZED (
    SELECT r.product_id AS id, r.promocion_id, pr.nombre AS promocion, r.tipo, r.fin,
           public.promocion_texto_corto(r.tipo, r.precio, r.por_unidad, coalesce(r.requiere_texto, rq.nombre), pr.nombre, 'producto') AS texto_corto,
           r.requiere_product_id AS otro_id, coalesce(r.requiere_texto, rq.nombre) AS otro
      FROM public.promocion_reglas r
      JOIN public.promociones pr ON pr.id = r.promocion_id AND pr.estado = 'activa'
      LEFT JOIN public.products rq ON rq.id = r.requiere_product_id
     WHERE r.activa AND r.product_id IS NOT NULL AND v_hoy BETWEEN coalesce(r.inicio, v_hoy) AND coalesce(r.fin, v_hoy)
    UNION ALL
    SELECT r.requiere_product_id, r.promocion_id, pr.nombre, r.tipo, r.fin,
           public.promocion_texto_corto(r.tipo, r.precio, r.por_unidad, coalesce(r.producto_texto, pp.nombre), pr.nombre, 'requiere'),
           r.product_id, coalesce(r.producto_texto, pp.nombre)
      FROM public.promocion_reglas r
      JOIN public.promociones pr ON pr.id = r.promocion_id AND pr.estado = 'activa'
      LEFT JOIN public.products pp ON pp.id = r.product_id
     WHERE r.activa AND r.requiere_product_id IS NOT NULL AND v_hoy BETWEEN coalesce(r.inicio, v_hoy) AND coalesce(r.fin, v_hoy)
    UNION ALL
    -- Promoción por producto sin regla que la describa.
    SELECT g.erp_product_id, g.promocion_id, pr.nombre, 'promocion', g.fin,
           public.promocion_texto_corto('promocion', NULL, NULL, NULL, pr.nombre), NULL, NULL
      FROM public.promocion_renglon g
      JOIN public.promociones pr ON pr.id = g.promocion_id AND pr.estado = 'activa'
     WHERE g.estado = 'abierto' AND v_hoy BETWEEN g.inicio AND g.fin
       AND NOT EXISTS (SELECT 1 FROM public.promocion_reglas r2
                        WHERE r2.promocion_id = g.promocion_id AND r2.activa
                          AND g.erp_product_id IN (r2.product_id, r2.requiere_product_id))
  ),
  elegidos AS MATERIALIZED (
    SELECT * FROM promo WHERE v_ids IS NULL OR id = ANY (v_ids)
  ),
  exist AS MATERIALIZED (
    SELECT i.erp_product_id AS id, sum(i.cantidad) AS existencia
      FROM public.inventory i
     WHERE i.erp_sucursal_id = v_erp AND i.cantidad > 0 AND NOT coalesce(i.is_vencidos, false)
       AND i.erp_product_id IN (SELECT id FROM elegidos)
     GROUP BY 1
  ),
  vendido AS (
    SELECT s.erp_product_id AS id, sum(s.cantidad) AS vendido
      FROM public.sales_invoices si JOIN public.sales_invoice_items s ON s.invoice_id = si.id
     WHERE si.branch_id = p_branch AND si.fecha >= v_hoy - 30 AND public.venta_valida(si.estado)
       AND s.erp_product_id IN (SELECT id FROM elegidos)
     GROUP BY 1
  )
  SELECT coalesce(json_agg(t ORDER BY t.vendido DESC, t.nombre, t.promocion), '[]'::json) FROM (
    SELECT e.id AS product_id, p.nombre, p.foto_url AS foto,
           (SELECT round(pp.vineta, 2) FROM public.product_precios pp
             WHERE pp.product_id = p.id AND pp.activo AND pp.vineta > 0
             ORDER BY coalesce(pp.factor, 1), pp.vineta DESC LIMIT 1) AS precio,
           e.promocion_id, e.promocion, e.tipo, e.texto_corto, e.otro_id AS requiere_product_id, e.otro AS requiere,
           e.fin, coalesce(x.existencia, 0) AS existencia, coalesce(v.vendido, 0) AS vendido
      FROM elegidos e
      JOIN public.products p ON p.id = e.id AND p.activo IS DISTINCT FROM false AND NOT coalesce(p.oculto_en_ventas, false)
      LEFT JOIN exist x ON x.id = e.id
      LEFT JOIN vendido v ON v.id = e.id
     WHERE v_ids IS NOT NULL OR x.existencia > 0
  ) t);
END $function$;
REVOKE EXECUTE ON FUNCTION public.preventa_promociones(bigint, integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preventa_promociones(bigint, integer[]) TO authenticated, service_role;

-- La etiqueta de la fila sale del mismo sitio: `texto_corto` en
-- preventa_venta_cruzada.promociones (campo nuevo, nada se quita). Y la
-- promoción por producto ya no se repite cuando una regla la describe (IREN
-- FORTE salía dos veces en el globo).
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_venta_cruzada(bigint,integer[])'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$                        (r.product_id = ANY (v_ids)) AS en_la_venta
$q$,
     $q$                        (r.product_id = ANY (v_ids)) AS en_la_venta,
                        public.promocion_texto_corto(r.tipo, r.precio, r.por_unidad,
                          CASE WHEN r.product_id = ANY (v_ids) THEN coalesce(r.requiere_texto, rq.nombre)
                               ELSE coalesce(r.producto_texto, rpp.nombre) END, pr.nombre,
                          CASE WHEN r.product_id = ANY (v_ids) THEN 'producto' ELSE 'requiere' END) AS texto_corto
$q$),
    ($q$                   LEFT JOIN public.products rq ON rq.id = r.requiere_product_id
$q$,
     $q$                   LEFT JOIN public.products rq ON rq.id = r.requiere_product_id
                   LEFT JOIN public.products rpp ON rpp.id = r.product_id
$q$),
    ($q$WHERE g.estado = 'abierto' AND v_hoy BETWEEN g.inicio AND g.fin AND g.erp_product_id = ANY (v_ids)) t)$q$,
     $q$WHERE g.estado = 'abierto' AND v_hoy BETWEEN g.inicio AND g.fin AND g.erp_product_id = ANY (v_ids)
                    -- Sin repetir la promoción que ya describe una regla (mismo criterio que preventa_promociones).
                    AND NOT EXISTS (SELECT 1 FROM public.promocion_reglas r2
                                     WHERE r2.promocion_id = g.promocion_id AND r2.activa
                                       AND g.erp_product_id IN (r2.product_id, r2.requiere_product_id))) t)$q$),
    ($q$'promocion', NULL, NULL, NULL, NULL, g.inicio, g.fin, true
$q$,
     $q$'promocion', NULL, NULL, NULL, NULL, g.inicio, g.fin, true,
                        public.promocion_texto_corto('promocion', NULL, NULL, NULL, pr.nombre)
$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'preventa_venta_cruzada no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
