SET lock_timeout = '5s';

-- Velocidad (lista de la 3.0, punto 6, 2026-12-11): `lotes_al_dia` corre cada
-- 5 min y costaba ~226k bloques y ~1.2 s por llamada sin cambiar casi nada.
-- Tres causas, ninguna en lo que hace la función:
--  1. Los upserts mandaban TODAS las filas al ON CONFLICT y el filtro
--     `IS DISTINCT FROM` descartaba después: cada fila sondea el índice y el
--     heap aunque no cambie (paso 4: 16,347 conflictos, 0 cambios, 68k bloques).
--     Ahora se descarta antes con un hash join contra la tabla; el ON CONFLICT
--     se queda por si otra transacción escribe en el medio.
--  2. Lo mismo con los INSERT ... DO NOTHING de lotes nuevos: anti-join antes.
--  3. En `lotes_repartir_generico`, el remanente del GENERICO sumaba
--     `asignado` con una subconsulta por fila de `g` (6,134 × 1,076 filas
--     recorridas, ~600 ms). Ahora se agrega una vez y se une.
-- El resultado es el mismo: misma cadencia, mismas filas escritas.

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
    SELECT l.id lote_id, i.erp_sucursal_id, coalesce(i.is_vencidos, false) vencidos, sum(i.cantidad)::int existencia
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

CREATE OR REPLACE FUNCTION public.lotes_de_compras(p_ids bigint[] DEFAULT NULL::bigint[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_n int; v_m int;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _lc (
    registro_id bigint, product_id int, lote text, origen text, vence date, vineta numeric,
    id_prp bigint, unidades_pres numeric, costo numeric, prov_nom text, prov_nit text, fecha date,
    precio_retenido numeric
  ) ON COMMIT DROP;
  TRUNCATE _lc;
  INSERT INTO _lc
  SELECT c.id, c.erp_product_id,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'E' || c.id || CASE WHEN l.n > 1 THEN '-' || l.k ELSE '' END
              ELSE lote_normal(l.lote) END,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'interno' ELSE 'laboratorio' END,
         l.vence, coalesce(l.vineta, c.vineta),
         CASE WHEN c.id_presentacion ~ '^\d+$' THEN c.id_presentacion::bigint END, c.unidades_por_presentacion,
         c.costo_unidad, c.proveedor_nombre, c.proveedor_nit, c.fecha_documento,
         -- Sólo retiene el lote que de verdad vale más que el precio que se quedó.
         CASE WHEN c.precio_retenido > 0 AND coalesce(l.vineta, c.vineta) > c.precio_retenido + 0.005 THEN c.precio_retenido END
  FROM compra_registro c
  CROSS JOIN LATERAL (
    SELECT x->>'lote' lote, nullif(x->>'vence', '')::date vence, nullif(x->>'vineta', '')::numeric vineta,
           k, count(*) OVER () n
    FROM jsonb_array_elements(coalesce(c.lotes, '[]')) WITH ORDINALITY AS t(x, k)
    UNION ALL
    SELECT c.lote, c.vence, NULL, 1, 1 WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
  ) l
  WHERE c.tipo IN ('producto', 'regalo') AND c.uso = 'venta' AND c.erp_product_id IS NOT NULL
    AND (p_ids IS NULL OR c.id = ANY (p_ids));

  -- Lotes nuevos con todos sus datos (los que ya existen se descartan antes
  -- del ON CONFLICT).
  INSERT INTO lotes (product_id, lote, origen, vence, vineta, vineta_id_prp, vineta_unidades, vineta_confirmada,
                     costo_unidad, costo_confirmado, proveedor_nombre, proveedor_nit, compra_registro_id, primera_entrada,
                     precio_retenido)
  SELECT DISTINCT ON (product_id, lote) product_id, lote, origen, vence, vineta, id_prp, unidades_pres, vineta IS NOT NULL,
         costo, costo IS NOT NULL, prov_nom, prov_nit, registro_id, fecha, precio_retenido
  FROM _lc c
  WHERE NOT EXISTS (SELECT 1 FROM lotes l WHERE l.product_id = c.product_id AND l.lote = c.lote)
  ORDER BY product_id, lote, fecha DESC, registro_id DESC
  ON CONFLICT (product_id, lote) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- Lotes que ya existían: la última compra de ese lote manda.
  UPDATE lotes t SET
    vineta = x.vineta, vineta_id_prp = x.id_prp, vineta_unidades = x.unidades_pres,
    vineta_confirmada = x.vineta IS NOT NULL,
    costo_unidad = x.costo, costo_confirmado = x.costo IS NOT NULL,
    proveedor_nombre = x.prov_nom, proveedor_nit = x.prov_nit,
    compra_registro_id = x.registro_id, primera_entrada = coalesce(t.primera_entrada, x.fecha),
    vence = coalesce(t.vence, x.vence), precio_retenido = x.precio_retenido, updated_at = now()
  FROM (SELECT DISTINCT ON (product_id, lote) * FROM _lc ORDER BY product_id, lote, fecha DESC, registro_id DESC) x
  WHERE t.product_id = x.product_id AND t.lote = x.lote
    AND t.compra_registro_id IS DISTINCT FROM x.registro_id
    AND (t.compra_registro_id IS NULL OR t.compra_registro_id < x.registro_id);
  GET DIAGNOSTICS v_m = ROW_COUNT;
  RETURN v_n + v_m;
END $function$;

CREATE OR REPLACE FUNCTION public.lotes_repartir_generico()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_n int;
BEGIN
  -- Unidades que entraron y si viven en GENERICO, desde el registro de compras.
  WITH ent AS (
    SELECT e.product_id, e.registro_id, c.erp_compra_id, e.lote, e.unidades
    FROM lotes_entradas_de_compras() e JOIN compra_registro c ON c.id = e.registro_id
  ),
  agg AS (
    SELECT e.product_id, e.lote, sum(e.unidades) unidades,
           bool_or(e.lote ~ '^E\d+(-\d+)?$'
                   OR EXISTS (SELECT 1 FROM purchase_receipts p JOIN purchase_receipt_items i ON i.receipt_id = p.id
                              WHERE p.erp_purchase_id = e.erp_compra_id AND i.erp_product_id = e.product_id
                                AND lote_normal(i.lote) = 'INICIAL')) gen
    FROM ent e GROUP BY 1, 2
  )
  UPDATE lotes t SET unidades_entrada = a.unidades, en_generico = (t.origen = 'interno' OR a.gen), updated_at = now()
  FROM agg a
  WHERE t.product_id = a.product_id AND t.lote = a.lote
    AND (t.unidades_entrada IS DISTINCT FROM a.unidades OR t.en_generico IS DISTINCT FROM (t.origen = 'interno' OR a.gen));

  -- Los traslados (`lote_traslados`) los rehace su propio cron cada 30 min:
  -- cuestan ~3 s y cambian poco; aquí sólo se leen.

  CREATE TEMP TABLE IF NOT EXISTS _rep (lote_id bigint, erp_sucursal_id smallint, existencia int) ON COMMIT DROP;
  TRUNCATE _rep;
  CREATE INDEX IF NOT EXISTS _rep_lote ON _rep (lote_id);
  WITH g AS (
    -- el GENERICO de cada sucursal (la fila INICIAL de la copia)
    SELECT l.product_id, l.id inicial_id, e.erp_sucursal_id suc, sum(e.existencia)::int total
    FROM lotes l JOIN lote_existencias e ON e.lote_id = l.id AND NOT e.vencidos
    WHERE l.lote = 'INICIAL'
    GROUP BY 1, 2, 3
  ),
  ent AS (
    -- lo que entró de cada lote a cada lugar: la carga (menos lo que salió
    -- directo) y los traslados recibidos
    SELECT l.id lote_id, l.product_id, e.lugar suc,
           sum(e.unidades) - coalesce((SELECT sum(x.unidades) FROM lote_traslados x WHERE x.fuente = 'compra' AND x.lote_id = l.id AND x.desde = e.lugar), 0) u
    FROM lotes_entradas_de_compras() e JOIN lotes l ON l.product_id = e.product_id AND l.lote = e.lote AND l.en_generico
    GROUP BY 1, 2, 3
    UNION ALL
    SELECT x.lote_id, x.product_id, x.hacia, sum(x.unidades)
    FROM lote_traslados x JOIN lotes l ON l.id = x.lote_id AND l.en_generico
    GROUP BY 1, 2, 3
  ),
  orden AS (
    SELECT z.lote_id, z.product_id, z.suc, g.total, z.u,
           sum(z.u) OVER (PARTITION BY z.product_id, z.suc
                          ORDER BY l.vence DESC NULLS FIRST, l.primera_entrada DESC NULLS LAST, l.id DESC
                          ROWS UNBOUNDED PRECEDING) acum
    FROM (SELECT lote_id, product_id, suc, greatest(0, sum(u))::int u FROM ent GROUP BY 1, 2, 3) z
    JOIN lotes l ON l.id = z.lote_id
    JOIN g ON g.product_id = z.product_id AND g.suc = z.suc
  ),
  asignado AS (
    SELECT lote_id, product_id, suc, greatest(0, least(u, total - (acum - u)))::int ex FROM orden
  ),
  -- Lo asignado por producto y sucursal, sumado una vez (antes era una
  -- subconsulta por cada fila de `g`).
  asignado_suc AS (
    SELECT product_id, suc, sum(ex) ex FROM asignado GROUP BY 1, 2
  )
  INSERT INTO _rep
  SELECT lote_id, suc, ex FROM asignado WHERE ex > 0
  UNION ALL
  SELECT g.inicial_id, g.suc, g.total - coalesce(s.ex, 0)::int
  FROM g LEFT JOIN asignado_suc s ON s.product_id = g.product_id AND s.suc = g.suc;

  -- Sólo lo que cambió llega al ON CONFLICT.
  INSERT INTO lote_existencias_calculadas AS d (lote_id, erp_sucursal_id, existencia)
  SELECT r.lote_id, r.erp_sucursal_id, r.existencia FROM _rep r
  LEFT JOIN lote_existencias_calculadas x ON x.lote_id = r.lote_id AND x.erp_sucursal_id = r.erp_sucursal_id
  WHERE x.lote_id IS NULL OR x.existencia IS DISTINCT FROM r.existencia
  ON CONFLICT (lote_id, erp_sucursal_id) DO UPDATE SET existencia = EXCLUDED.existencia, updated_at = now()
  WHERE d.existencia IS DISTINCT FROM EXCLUDED.existencia;
  UPDATE lote_existencias_calculadas d SET existencia = 0, updated_at = now()
  WHERE d.existencia <> 0 AND NOT EXISTS (SELECT 1 FROM _rep r WHERE r.lote_id = d.lote_id AND r.erp_sucursal_id = d.erp_sucursal_id);

  -- La cadena: la suma de las sucursales.
  WITH s AS (
    SELECT l.id, CASE WHEN l.en_generico OR l.lote = 'INICIAL'
                      THEN coalesce((SELECT sum(r.existencia) FROM _rep r WHERE r.lote_id = l.id), 0)::int END ex
    FROM lotes l WHERE l.en_generico OR l.lote = 'INICIAL' OR l.existencia_calculada IS NOT NULL
  )
  UPDATE lotes t SET existencia_calculada = s.ex, updated_at = now()
  FROM s WHERE t.id = s.id AND t.existencia_calculada IS DISTINCT FROM s.ex;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $function$;
