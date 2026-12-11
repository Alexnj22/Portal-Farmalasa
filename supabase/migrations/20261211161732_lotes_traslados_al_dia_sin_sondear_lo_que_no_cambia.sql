SET lock_timeout = '5s';

-- Velocidad (lista de la 3.0, punto 6, 2026-12-11): `lotes_traslados_al_dia`
-- (cron cada 30 min) costaba ~506k bloques y ~3.4 s por llamada. Lo mismo que
-- `lotes_al_dia`, sin tocar lo que hace:
--  1. El upsert final mandaba las ~45k filas al ON CONFLICT y descartaba
--     después: ahora se descarta antes con un hash join contra la tabla.
--  2. `gen` buscaba la primera entrada con una subconsulta sobre el CTE `cap`
--     por cada fila: ahora se agrega una vez y se une.
--  3. Lo que queda en INICIAL sumaba `_lt` dos veces por fila: ahora una vez.
-- Mismas filas escritas, misma cadencia.

CREATE OR REPLACE FUNCTION public.lotes_traslados_al_dia()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_n int; v_m int;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _ec (registro_id bigint, product_id int, lote text, vence date, k int, lugar smallint, unidades numeric, reparto jsonb, cargado_at timestamptz) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _tr (fuente text, fuente_id text, renglon int, product_id int, lote text, desde smallint, hacia smallint, unidades numeric, enviado_at timestamptz) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _lt (fuente text, fuente_id text, renglon int, product_id int, lote_id bigint, asignacion text, desde smallint, hacia smallint, unidades numeric, enviado_at timestamptz) ON COMMIT DROP;
  TRUNCATE _ec; TRUNCATE _tr; TRUNCATE _lt;
  CREATE INDEX IF NOT EXISTS _lt_renglon ON _lt (fuente, fuente_id, renglon);
  CREATE INDEX IF NOT EXISTS _lt_lote ON _lt (lote_id);
  INSERT INTO _ec SELECT * FROM lotes_entradas_de_compras();
  ANALYZE _ec;

  -- Bodega → sucursal (pedidos).
  INSERT INTO _tr
  SELECT 'pedido', l.id::text, r.k::int, l.erp_product_id, lote_normal(coalesce(r.x->>'lote', '')), 6, l.erp_sucursal_id::smallint,
         (r.x->>'cantidad')::numeric * coalesce(pp.unidades, nullif(substring(l.detalle->>'presentacion' from '\((\d+)\)\s*$'), '')::numeric, 1),
         coalesce(l.enviado_at, l.created_at)
  FROM pedido_traslado_linea l
  CROSS JOIN LATERAL jsonb_array_elements(l.detalle->'renglones') WITH ORDINALITY r(x, k)
  LEFT JOIN producto_presentaciones pp ON l.detalle->>'id_presentacion_erp' ~ '^\d+$' AND pp.id_prp = (l.detalle->>'id_presentacion_erp')::bigint
  WHERE l.estado IN ('enviada', 'recibida') AND jsonb_typeof(l.detalle->'renglones') = 'array'
    AND (r.x->>'cantidad') ~ '^\d+(\.\d+)?$';

  -- Entre sucursales.
  INSERT INTO _tr
  SELECT 'sucursal', a.id::text, d.k::int, (d.x->>'erp_product_id')::int, lote_normal(coalesce(d.x->>'numero_lote', '')),
         (a.metadata->'erp_traslado'->>'erp_sucursal_origen')::smallint, (a.metadata->'erp_traslado'->>'erp_sucursal_destino')::smallint,
         (d.x->>'cantidad')::numeric * coalesce(nullif(d.x->>'unidad', '')::numeric, 1),
         coalesce(nullif(a.metadata->'erp_traslado'->>'at', '')::timestamptz, a.created_at)
  FROM approval_requests a
  CROSS JOIN LATERAL jsonb_array_elements(a.metadata->'erp_traslado'->'detalle') WITH ORDINALITY d(x, k)
  WHERE jsonb_typeof(a.metadata->'erp_traslado'->'detalle') = 'array'
    AND a.metadata->'erp_traslado'->>'erp_sucursal_origen' ~ '^\d+$' AND a.metadata->'erp_traslado'->>'erp_sucursal_destino' ~ '^\d+$'
    AND d.x->>'erp_product_id' ~ '^\d+$' AND (d.x->>'cantidad') ~ '^\d+(\.\d+)?$';

  -- Lo que la carga de la compra mandó directo a las sucursales: sale el lote
  -- de esa compra que vence primero (así reparte `cargar-compra-erp`).
  INSERT INTO _tr
  SELECT DISTINCT ON (e.registro_id, m.erp_sucursal_id) 'compra', e.registro_id::text, m.erp_sucursal_id, e.product_id, e.lote,
         e.lugar, m.erp_sucursal_id::smallint, r.value::numeric, e.cargado_at
  FROM _ec e
  CROSS JOIN LATERAL jsonb_each_text(e.reparto) r
  JOIN erp_sucursal_map m ON m.branch_id::text = r.key
  WHERE e.reparto IS NOT NULL AND r.value ~ '^\d+(\.\d+)?$' AND r.value::numeric > 0
  ORDER BY e.registro_id, m.erp_sucursal_id, e.vence NULLS LAST, e.k;

  -- Con nombre: el lote real.
  INSERT INTO _lt
  SELECT t.fuente, t.fuente_id, t.renglon, t.product_id, l.id, CASE WHEN l.id IS NULL THEN 'sin_lote' ELSE 'real' END,
         t.desde, t.hacia, t.unidades, t.enviado_at
  FROM _tr t LEFT JOIN lotes l ON l.product_id = t.product_id AND l.lote = t.lote
  WHERE t.lote <> 'INICIAL';
  ANALYZE _tr; ANALYZE _lt;

  -- GENERICO que sale de un lugar: el que vence primero entre los lotes que
  -- viven en GENERICO y entraron ahí. Dos pasadas: Bodega (sus entradas son las
  -- compras), después las sucursales (sus entradas, lo que recibieron).
  FOR i IN 1..2 LOOP
    WITH cap0 AS (
      -- entradas por compra en el lugar de la carga, menos lo que salió directo
      SELECT l.id lote_id, l.product_id, e.lugar, l.vence, l.primera_entrada,
             sum(e.unidades) - coalesce((SELECT sum(x.unidades) FROM _lt x WHERE x.fuente = 'compra' AND x.lote_id = l.id AND x.desde = e.lugar), 0) c
      FROM _ec e JOIN lotes l ON l.product_id = e.product_id AND l.lote = e.lote AND l.en_generico
      GROUP BY 1, 2, 3, 4, 5
      UNION ALL
      -- entradas por traslado (las ya asignadas)
      SELECT x.lote_id, x.product_id, x.hacia, l.vence, l.primera_entrada, sum(x.unidades)
      FROM _lt x JOIN lotes l ON l.id = x.lote_id AND l.en_generico
      GROUP BY 1, 2, 3, 4, 5
    ),
    cap AS (
      SELECT lote_id, product_id, lugar, c,
             sum(c) OVER (PARTITION BY product_id, lugar ORDER BY vence NULLS LAST, primera_entrada NULLS LAST, lote_id ROWS UNBOUNDED PRECEDING) cacum,
             min(primera_entrada) OVER (PARTITION BY product_id, lugar) desde_fecha
      FROM (SELECT lote_id, product_id, lugar, vence, primera_entrada, sum(c) c FROM cap0 GROUP BY 1, 2, 3, 4, 5) z
      WHERE c > 0
    ),
    -- La primera entrada conocida por producto y lugar, una vez (antes, una
    -- subconsulta sobre `cap` por cada fila de `_tr`).
    cap_desde AS (
      SELECT product_id, lugar, min(desde_fecha) desde_fecha FROM cap GROUP BY 1, 2
    ),
    gen AS (
      SELECT t.*, sum(t.unidades) OVER (PARTITION BY t.product_id, t.desde ORDER BY t.enviado_at, t.fuente, t.fuente_id, t.renglon ROWS UNBOUNDED PRECEDING) tacum
      FROM _tr t
      LEFT JOIN cap_desde cd ON cd.product_id = t.product_id AND cd.lugar = t.desde
      WHERE t.lote = 'INICIAL' AND CASE WHEN i = 1 THEN t.desde = 6 ELSE t.desde <> 6 END
        -- lo que salió antes de la primera entrada conocida es mercadería de antes
        AND t.enviado_at::date >= coalesce(cd.desde_fecha, 'infinity'::date)
    ),
    parte AS (
      SELECT g.fuente, g.fuente_id, g.renglon, g.product_id, c.lote_id, g.desde, g.hacia, g.enviado_at,
             least(g.tacum, c.cacum) - greatest(g.tacum - g.unidades, c.cacum - c.c) u
      FROM gen g JOIN cap c ON c.product_id = g.product_id AND c.lugar = g.desde
      WHERE least(g.tacum, c.cacum) - greatest(g.tacum - g.unidades, c.cacum - c.c) > 0
    )
    INSERT INTO _lt
    SELECT fuente, fuente_id, renglon, product_id, lote_id, 'fefo', desde, hacia, u, enviado_at FROM parte;
  END LOOP;

  -- Lo que viajó como GENERICO y no alcanzó ningún lote: queda en INICIAL.
  INSERT INTO _lt
  SELECT t.fuente, t.fuente_id, t.renglon, t.product_id, ini.id, 'sin_lote', t.desde, t.hacia,
         t.unidades - coalesce(ya.u, 0), t.enviado_at
  FROM _tr t
  LEFT JOIN lotes ini ON ini.product_id = t.product_id AND ini.lote = 'INICIAL'
  LEFT JOIN (SELECT fuente, fuente_id, renglon, sum(unidades) u FROM _lt GROUP BY 1, 2, 3) ya
    ON ya.fuente = t.fuente AND ya.fuente_id = t.fuente_id AND ya.renglon = t.renglon
  WHERE t.lote = 'INICIAL'
    AND t.unidades - coalesce(ya.u, 0) > 0.0001;

  -- Sólo lo que cambió (se descarta antes de llegar al ON CONFLICT, que
  -- sondea el índice por cada fila).
  INSERT INTO lote_traslados AS d (fuente, fuente_id, renglon, product_id, lote_id, asignacion, desde, hacia, unidades, enviado_at)
  SELECT n.* FROM (
    SELECT fuente, fuente_id, renglon, product_id, lote_id, max(asignacion) asignacion, desde, hacia, sum(unidades) unidades, min(enviado_at) enviado_at
    FROM _lt GROUP BY fuente, fuente_id, renglon, product_id, lote_id, desde, hacia
  ) n
  LEFT JOIN lote_traslados x
    ON x.fuente = n.fuente AND x.fuente_id = n.fuente_id AND x.renglon = n.renglon AND coalesce(x.lote_id, 0) = coalesce(n.lote_id, 0)
  WHERE x.fuente IS NULL
     OR (x.asignacion, x.desde, x.hacia, x.unidades, x.enviado_at) IS DISTINCT FROM (n.asignacion, n.desde, n.hacia, n.unidades, n.enviado_at)
  ON CONFLICT (fuente, fuente_id, renglon, (coalesce(lote_id, 0))) DO UPDATE SET
    asignacion = EXCLUDED.asignacion, product_id = EXCLUDED.product_id, desde = EXCLUDED.desde, hacia = EXCLUDED.hacia,
    unidades = EXCLUDED.unidades, enviado_at = EXCLUDED.enviado_at, updated_at = now()
  WHERE (d.asignacion, d.desde, d.hacia, d.unidades, d.enviado_at) IS DISTINCT FROM
        (EXCLUDED.asignacion, EXCLUDED.desde, EXCLUDED.hacia, EXCLUDED.unidades, EXCLUDED.enviado_at);
  GET DIAGNOSTICS v_n = ROW_COUNT;

  DELETE FROM lote_traslados d
  WHERE NOT EXISTS (SELECT 1 FROM _lt x WHERE x.fuente = d.fuente AND x.fuente_id = d.fuente_id AND x.renglon = d.renglon
                      AND coalesce(x.lote_id, 0) = coalesce(d.lote_id, 0));
  GET DIAGNOSTICS v_m = ROW_COUNT;
  RETURN v_n + v_m;
END $function$;
