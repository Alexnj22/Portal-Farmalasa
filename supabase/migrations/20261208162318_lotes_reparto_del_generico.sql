SET lock_timeout = '5s';

-- Paso 3, reparto de GENERICO (decisión del usuario, 2026-12-08). El ERP sólo
-- informa el total de GENERICO; el portal sabe qué entradas lo formaron (lotes
-- internos y lotes impresos que el ERP recibió como GENERICO). Se reparte a
-- nivel cadena con la regla de la preventa: sale primero lo que vence antes y, a
-- igual vencimiento, lo que entró primero. Lo que queda es lo último en salir.
-- Lo que sobra (mercadería de antes de la primera compra cargada) queda en el
-- lote INICIAL. Es un cálculo, no un conteo: vive en `existencia_calculada`.

ALTER TABLE public.lotes
  ADD COLUMN IF NOT EXISTS unidades_entrada numeric,
  ADD COLUMN IF NOT EXISTS en_generico boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS existencia_calculada integer;
COMMENT ON COLUMN public.lotes.en_generico IS 'Sus unidades viven en GENERICO del ERP: lote interno, o lote impreso que el ERP recibió como GENERICO.';
COMMENT ON COLUMN public.lotes.existencia_calculada IS 'Reparto del GENERICO de la cadena (vence antes / entró antes sale primero). Sólo para lotes en_generico y el INICIAL.';

CREATE OR REPLACE FUNCTION public.lotes_repartir_generico()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE v_n int;
BEGIN
  -- Unidades que entraron y si viven en GENERICO, desde el registro de compras.
  WITH ent AS (
    SELECT c.erp_product_id product_id, c.id registro_id, c.erp_compra_id,
           CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'E' || c.id || CASE WHEN l.n > 1 THEN '-' || l.k ELSE '' END
                ELSE lote_normal(l.lote) END lote,
           l.unidades
    FROM compra_registro c
    CROSS JOIN LATERAL (
      SELECT x->>'lote' lote, nullif(x->>'unidades', '')::numeric unidades, k, count(*) OVER () n
      FROM jsonb_array_elements(coalesce(c.lotes, '[]')) WITH ORDINALITY AS t(x, k)
      UNION ALL SELECT c.lote, c.unidades, 1, 1 WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
    ) l
    WHERE c.tipo IN ('producto', 'regalo') AND c.uso = 'venta' AND c.erp_product_id IS NOT NULL
  ),
  agg AS (
    SELECT e.product_id, e.lote, sum(e.unidades) unidades,
           bool_or(e.lote LIKE 'E%' AND e.lote ~ '^E\d+(-\d+)?$'
                   OR EXISTS (SELECT 1 FROM purchase_receipts p JOIN purchase_receipt_items i ON i.receipt_id = p.id
                              WHERE p.erp_purchase_id = e.erp_compra_id AND i.erp_product_id = e.product_id
                                AND lote_normal(i.lote) = 'INICIAL')) gen
    FROM ent e GROUP BY 1, 2
  )
  UPDATE lotes t SET unidades_entrada = a.unidades, en_generico = (t.origen = 'interno' OR a.gen), updated_at = now()
  FROM agg a
  WHERE t.product_id = a.product_id AND t.lote = a.lote
    AND (t.unidades_entrada IS DISTINCT FROM a.unidades OR t.en_generico IS DISTINCT FROM (t.origen = 'interno' OR a.gen));

  -- El reparto.
  WITH g AS (
    SELECT l.product_id, l.id inicial_id, coalesce(sum(e.existencia), 0)::int total
    FROM lotes l LEFT JOIN lote_existencias e ON e.lote_id = l.id AND NOT e.vencidos
    WHERE l.lote = 'INICIAL'
    GROUP BY 1, 2
  ),
  orden AS (
    SELECT t.id, t.product_id, g.total, coalesce(t.unidades_entrada, 0)::int u,
           -- acumulado desde lo último en salir
           sum(coalesce(t.unidades_entrada, 0)::int) OVER (
             PARTITION BY t.product_id
             ORDER BY t.vence DESC NULLS FIRST, t.primera_entrada DESC NULLS LAST, t.id DESC
             ROWS UNBOUNDED PRECEDING) acum
    FROM lotes t JOIN g ON g.product_id = t.product_id
    WHERE t.en_generico
  ),
  asignado AS (
    SELECT id, product_id, greatest(0, least(u, total - (acum - u)))::int ex FROM orden
  ),
  todo AS (
    SELECT id, ex FROM asignado
    UNION ALL
    SELECT g.inicial_id, g.total - coalesce((SELECT sum(ex) FROM asignado a WHERE a.product_id = g.product_id), 0)::int FROM g
  )
  UPDATE lotes t SET existencia_calculada = todo.ex, updated_at = now()
  FROM todo WHERE t.id = todo.id AND t.existencia_calculada IS DISTINCT FROM todo.ex;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- Un lote que dejó de vivir en GENERICO ya no lleva cálculo.
  UPDATE lotes SET existencia_calculada = NULL, updated_at = now()
  WHERE NOT en_generico AND lote <> 'INICIAL' AND existencia_calculada IS NOT NULL;
  RETURN v_n;
END $$;
REVOKE EXECUTE ON FUNCTION public.lotes_repartir_generico() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lotes_repartir_generico() TO service_role;

-- ── Lotes y existencia al día (cada 5 minutos, mientras corre la copia del inventario) ──
CREATE OR REPLACE FUNCTION public.lotes_al_dia()
RETURNS json LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE
  v_nuevos int; v_datos int; v_exist int; v_ceros int; v_reparto int;
BEGIN
  -- 1. Lotes nuevos que aparecen en la existencia.
  INSERT INTO lotes (product_id, lote, origen, vence)
  SELECT i.erp_product_id, lote_normal(i.lote),
         CASE WHEN lote_normal(i.lote) = 'INICIAL' THEN 'inicial' ELSE 'laboratorio' END,
         CASE WHEN lote_normal(i.lote) = 'INICIAL' THEN NULL ELSE min(i.fecha_vencimiento) END
  FROM inventory i
  WHERE i.cantidad <> 0
  GROUP BY i.erp_product_id, lote_normal(i.lote)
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

  -- 4. Existencia por lote y sucursal: sólo lo que cambió.
  WITH inv AS (
    SELECT l.id lote_id, i.erp_sucursal_id, coalesce(i.is_vencidos, false) vencidos, sum(i.cantidad)::int existencia
    FROM inventory i JOIN lotes l ON l.product_id = i.erp_product_id AND l.lote = lote_normal(i.lote)
    GROUP BY 1, 2, 3
  )
  INSERT INTO lote_existencias AS e (lote_id, erp_sucursal_id, vencidos, existencia)
  SELECT * FROM inv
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
END $$;
REVOKE EXECUTE ON FUNCTION public.lotes_al_dia() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lotes_al_dia() TO service_role;

