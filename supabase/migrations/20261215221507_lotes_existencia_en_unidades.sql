SET lock_timeout = '5s';

-- La existencia por lote, en UNIDADES (2026-12-15, con el «sí» del usuario).
-- `inventory` guarda una fila por presentación (79 CAJA + 10 BLISTER X 10) y el
-- factor viene en `detalle` («1x200»). El paso 4 sumaba las cantidades sin el
-- factor: ALERFIN en Bodega daba 89 en vez de 15,900 (2,260 filas lote ×
-- sucursal en 509 productos). Eso dejaba en 0 lotes viejos en el reparto del
-- GENERICO (Vencimientos, precio regular). Ahora se lee como
-- `inventory_daily_snapshot`. La historia de `lote_kardex` anterior a hoy queda
-- en cantidades mezcladas; el día del cambio muestra la corrección como
-- traslado_o_ajuste.
CREATE OR REPLACE FUNCTION public.lotes_al_dia()
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_nuevos int; v_datos int; v_exist int; v_ceros int; v_reparto int;
BEGIN
  -- 1. Lotes nuevos que aparecen en la existencia.
  INSERT INTO lotes (product_id, lote, origen, vence)
  SELECT n.product_id, n.lote, n.origen, n.vence
  FROM (
    SELECT i.erp_product_id product_id, lote_normal(i.lote) lote,
           CASE WHEN lote_normal(i.lote) = 'INICIAL' THEN 'inicial' ELSE 'laboratorio' END origen,
           CASE WHEN lote_normal(i.lote) = 'INICIAL' THEN NULL ELSE min(i.fecha_vencimiento) END vence
    FROM inventory i
    WHERE i.cantidad <> 0
    GROUP BY i.erp_product_id, lote_normal(i.lote)
  ) n
  WHERE NOT EXISTS (SELECT 1 FROM lotes l WHERE l.product_id = n.product_id AND l.lote = n.lote)
  ON CONFLICT (product_id, lote) DO NOTHING;
  GET DIAGNOSTICS v_nuevos = ROW_COUNT;

  -- 2. Viñeta (la de cada lote), costo y proveedor desde la carga de la compra;
  --    también nacen los lotes internos de lo que entró sin lote.
  v_datos := lotes_de_compras(NULL);

  -- 3. Lo que no tiene carga: viñeta y costo de la presentación base visible
  --    (por confirmar). Sólo se llena lo vacío.
  WITH base AS (
    SELECT DISTINCT ON (pp.product_id) pp.product_id, pp.id_prp, pp.unidades, pp.precios[1] vineta,
           pp.costo / nullif(pp.unidades, 0) costo_u
    FROM producto_presentaciones pp
    WHERE NOT pp.oculta AND pp.en_sistema AND pp.unidades > 0
    ORDER BY pp.product_id, pp.unidades, pp.id_prp
  )
  UPDATE lotes t SET
    vineta = coalesce(t.vineta, b.vineta), vineta_id_prp = coalesce(t.vineta_id_prp, b.id_prp),
    vineta_unidades = coalesce(t.vineta_unidades, b.unidades),
    costo_unidad = coalesce(t.costo_unidad, b.costo_u), updated_at = now()
  FROM base b
  WHERE t.product_id = b.product_id AND t.compra_registro_id IS NULL
    AND (t.vineta IS NULL OR t.costo_unidad IS NULL);

  -- 4. Existencia por lote y sucursal: sólo lo que cambió (se descarta antes
  --    de llegar al ON CONFLICT, que sondea el índice por cada fila).
  WITH inv AS (
    SELECT l.id lote_id, i.erp_sucursal_id, coalesce(i.is_vencidos, false) vencidos, sum(i.cantidad * coalesce((regexp_match(i.detalle, '\d+[xX](\d+)'))[1]::numeric, 1))::int existencia
    FROM inventory i JOIN lotes l ON l.product_id = i.erp_product_id AND l.lote = lote_normal(i.lote)
    GROUP BY 1, 2, 3
  )
  INSERT INTO lote_existencias AS e (lote_id, erp_sucursal_id, vencidos, existencia)
  SELECT inv.* FROM inv
  LEFT JOIN lote_existencias x
    ON x.lote_id = inv.lote_id AND x.erp_sucursal_id = inv.erp_sucursal_id AND x.vencidos = inv.vencidos
  WHERE x.lote_id IS NULL OR x.existencia IS DISTINCT FROM inv.existencia
  ON CONFLICT (lote_id, erp_sucursal_id, vencidos) DO UPDATE
    SET existencia = EXCLUDED.existencia, updated_at = now()
    WHERE e.existencia IS DISTINCT FROM EXCLUDED.existencia;
  GET DIAGNOSTICS v_exist = ROW_COUNT;

  -- 5. Lo que ya no está en la existencia queda en 0 (nunca se borra).
  UPDATE lote_existencias e SET existencia = 0, updated_at = now()
  WHERE e.existencia <> 0 AND NOT EXISTS (
    SELECT 1 FROM inventory i JOIN lotes l ON l.product_id = i.erp_product_id AND l.lote = lote_normal(i.lote)
    WHERE l.id = e.lote_id AND i.erp_sucursal_id = e.erp_sucursal_id AND coalesce(i.is_vencidos, false) = e.vencidos);
  GET DIAGNOSTICS v_ceros = ROW_COUNT;

  -- 6. Reparto del GENERICO entre las entradas que lo forman.
  v_reparto := lotes_repartir_generico();

  RETURN json_build_object('nuevos', v_nuevos, 'con_compra', v_datos, 'existencias', v_exist, 'a_cero', v_ceros, 'reparto', v_reparto);
END $function$;
