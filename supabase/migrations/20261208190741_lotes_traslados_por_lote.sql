SET lock_timeout = '5s';
-- Paso 4: traslados por lote (2026-12-08). Decisiones del usuario: el portal
-- asigna solo el lote de lo que viaja sin lote (sale el que vence primero en
-- el origen) y la sucursal sigue recibiendo por cantidades; el conteo corrige.
--
-- `lote_traslados`: cada traslado partido por lote. Tres fuentes:
--   pedido   → `pedido_traslado_linea` (Bodega → sucursal), con el lote que el
--              ERP mandó (regulados) o GENERICO;
--   sucursal → `approval_requests.metadata.erp_traslado.detalle` (entre
--              sucursales);
--   compra   → `compra_registro.reparto` (lo que la carga mandó directo a las
--              sucursales), con el lote de esa compra.
-- `asignacion`: real (el lote viajó con nombre), fefo (viajó como GENERICO y el
-- portal le asignó el que vence primero en el origen) o sin_lote (no alcanzó
-- ningún lote del portal: es mercadería de antes, queda en INICIAL).
--
-- Con eso el reparto del GENERICO deja de ser de toda la cadena y pasa a ser
-- por sucursal (`lote_existencias_calculadas`): lo que entró a cada sucursal de
-- cada lote es el tope, y su existencia GENERICO se reparte con la misma regla
-- (lo que queda es lo último en salir). `lotes.existencia_calculada` sigue
-- siendo la suma de la cadena.

CREATE TABLE IF NOT EXISTS public.lote_traslados (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fuente      text NOT NULL CHECK (fuente IN ('pedido', 'sucursal', 'compra')),
  fuente_id   text NOT NULL,
  renglon     integer NOT NULL,
  product_id  integer NOT NULL,
  lote_id     bigint REFERENCES public.lotes(id),
  asignacion  text NOT NULL CHECK (asignacion IN ('real', 'fefo', 'sin_lote')),
  desde       smallint NOT NULL,
  hacia       smallint NOT NULL,
  unidades    numeric NOT NULL,
  enviado_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS lote_traslados_uq ON public.lote_traslados (fuente, fuente_id, renglon, (coalesce(lote_id, 0)));
CREATE INDEX IF NOT EXISTS lote_traslados_lote_idx ON public.lote_traslados (lote_id);
CREATE INDEX IF NOT EXISTS lote_traslados_producto_idx ON public.lote_traslados (product_id, hacia);
ALTER TABLE public.lote_traslados ENABLE ROW LEVEL SECURITY;
CREATE POLICY lote_traslados_select ON public.lote_traslados FOR SELECT TO authenticated USING (true);

CREATE TABLE IF NOT EXISTS public.lote_existencias_calculadas (
  lote_id          bigint NOT NULL REFERENCES public.lotes(id),
  erp_sucursal_id  smallint NOT NULL,
  existencia       integer NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lote_id, erp_sucursal_id)
);
ALTER TABLE public.lote_existencias_calculadas ENABLE ROW LEVEL SECURITY;
CREATE POLICY lote_existencias_calculadas_select ON public.lote_existencias_calculadas FOR SELECT TO authenticated USING (true);
COMMENT ON TABLE public.lote_existencias_calculadas IS 'Reparto por sucursal del GENERICO entre los lotes que entraron ahí (compras y traslados). Es un cálculo, no un conteo.';

-- Las entradas de cada lote por compra: dónde se cargó, cuánto entró y cuánto
-- salió directo a cada sucursal. Una sola definición para los dos usos.
CREATE OR REPLACE FUNCTION public.lotes_entradas_de_compras()
RETURNS TABLE (registro_id bigint, product_id integer, lote text, vence date, k integer, lugar smallint, unidades numeric, reparto jsonb, cargado_at timestamptz)
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT c.id, c.erp_product_id,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'E' || c.id || CASE WHEN l.n > 1 THEN '-' || l.k ELSE '' END
              ELSE lote_normal(l.lote) END,
         l.vence, l.k::int,
         coalesce((SELECT p.erp_sucursal_id FROM purchase_receipts p WHERE p.erp_purchase_id = c.erp_compra_id LIMIT 1), 6)::smallint,
         l.unidades, c.reparto, c.cargado_at
  FROM compra_registro c
  CROSS JOIN LATERAL (
    SELECT x->>'lote' lote, nullif(x->>'vence', '')::date vence, nullif(x->>'unidades', '')::numeric unidades, k, count(*) OVER () n
    FROM jsonb_array_elements(coalesce(c.lotes, '[]')) WITH ORDINALITY AS t(x, k)
    UNION ALL SELECT c.lote, c.vence, c.unidades, 1, 1 WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
  ) l
  WHERE c.tipo IN ('producto', 'regalo') AND c.uso = 'venta' AND c.erp_product_id IS NOT NULL
$$;
REVOKE EXECUTE ON FUNCTION public.lotes_entradas_de_compras() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lotes_entradas_de_compras() TO service_role;

CREATE OR REPLACE FUNCTION public.lotes_traslados_al_dia()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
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
    gen AS (
      SELECT t.*, sum(t.unidades) OVER (PARTITION BY t.product_id, t.desde ORDER BY t.enviado_at, t.fuente, t.fuente_id, t.renglon ROWS UNBOUNDED PRECEDING) tacum
      FROM _tr t
      WHERE t.lote = 'INICIAL' AND CASE WHEN i = 1 THEN t.desde = 6 ELSE t.desde <> 6 END
        -- lo que salió antes de la primera entrada conocida es mercadería de antes
        AND t.enviado_at::date >= coalesce((SELECT min(c.desde_fecha) FROM cap c WHERE c.product_id = t.product_id AND c.lugar = t.desde), 'infinity'::date)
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
         t.unidades - coalesce((SELECT sum(x.unidades) FROM _lt x WHERE x.fuente = t.fuente AND x.fuente_id = t.fuente_id AND x.renglon = t.renglon), 0),
         t.enviado_at
  FROM _tr t LEFT JOIN lotes ini ON ini.product_id = t.product_id AND ini.lote = 'INICIAL'
  WHERE t.lote = 'INICIAL'
    AND t.unidades - coalesce((SELECT sum(x.unidades) FROM _lt x WHERE x.fuente = t.fuente AND x.fuente_id = t.fuente_id AND x.renglon = t.renglon), 0) > 0.0001;

  -- Sólo lo que cambió.
  INSERT INTO lote_traslados AS d (fuente, fuente_id, renglon, product_id, lote_id, asignacion, desde, hacia, unidades, enviado_at)
  SELECT fuente, fuente_id, renglon, product_id, lote_id, max(asignacion), desde, hacia, sum(unidades), min(enviado_at)
  FROM _lt GROUP BY fuente, fuente_id, renglon, product_id, lote_id, desde, hacia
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
END $$;
REVOKE EXECUTE ON FUNCTION public.lotes_traslados_al_dia() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lotes_traslados_al_dia() TO service_role;

-- El reparto del GENERICO, ahora por sucursal.
CREATE OR REPLACE FUNCTION public.lotes_repartir_generico()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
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
  )
  INSERT INTO _rep
  SELECT lote_id, suc, ex FROM asignado WHERE ex > 0
  UNION ALL
  SELECT g.inicial_id, g.suc, g.total - coalesce((SELECT sum(a.ex) FROM asignado a WHERE a.product_id = g.product_id AND a.suc = g.suc), 0)::int
  FROM g;

  INSERT INTO lote_existencias_calculadas AS d (lote_id, erp_sucursal_id, existencia)
  SELECT lote_id, erp_sucursal_id, existencia FROM _rep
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
END $$;
REVOKE EXECUTE ON FUNCTION public.lotes_repartir_generico() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lotes_repartir_generico() TO service_role;

-- Los traslados por lote: cada 30 minutos mientras corren las copias. Sólo SQL.
SELECT cron.schedule('lotes-traslados', '11,41 12-23,0-5 * * *', $cron$SELECT public.lotes_traslados_al_dia()$cron$);
