SET lock_timeout = '5s';

-- Kardex en sombra, dos ajustes de revisión a 20261218162151 (2026-12-18):
--
-- 1. Envíos: la salida de Bodega vale también en 'devuelta' y 'no_llego'.
--    Antes, un envío que pasaba a 'devuelta' perdía su fila (Bodega con
--    existencia que no tiene mientras el producto regresa) y con 'no_llego'
--    la salida se revertía para siempre. La vuelta, sólo 'devuelta_recibida'.
-- 2. «Llegó tarde» exige que los movimientos tardíos sumen exactamente la
--    diferencia del producto; no basta con que hoy cuadre y haya alguno.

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

  -- Envíos de Bodega a una sucursal (`envio_linea`, solicitud
  -- INVENTORY_TRANSFER_PUSH). La ida sale al enviarse; si la sucursal lo
  -- devolvió, la vuelta es otro viaje (2026-12-18: antes no entraban).
  -- La salida vale en todo estado posterior al envío: 'devuelta' (viene de
  -- vuelta, todavía no llegó a Bodega) y 'no_llego' (salió y se perdió)
  -- también. La vuelta sólo existe cuando Bodega la recibió.
  INSERT INTO _tr
  SELECT 'envio', e.id::text, r.k::int, e.erp_product_id, lote_normal(coalesce(r.x->>'lote', '')),
         (a.metadata->>'origen_erp_sucursal_id')::smallint, (a.metadata->>'erp_sucursal_id')::smallint,
         (r.x->>'cantidad')::numeric * coalesce(e.factor, 1), e.enviado_at
  FROM envio_linea e
  JOIN approval_requests a ON a.id = e.request_id
  CROSS JOIN LATERAL jsonb_array_elements(e.detalle->'renglones') WITH ORDINALITY r(x, k)
  WHERE e.estado IN ('enviada', 'aceptada', 'devuelta', 'devuelta_recibida', 'no_llego') AND e.enviado_at IS NOT NULL
    AND jsonb_typeof(e.detalle->'renglones') = 'array'
    AND a.metadata->>'origen_erp_sucursal_id' ~ '^\d+$' AND a.metadata->>'erp_sucursal_id' ~ '^\d+$'
    AND (r.x->>'cantidad') ~ '^\d+(\.\d+)?$'
  UNION ALL
  SELECT 'envio_vuelta', e.id::text, r.k::int, e.erp_product_id, lote_normal(coalesce(r.x->>'lote', '')),
         (a.metadata->>'erp_sucursal_id')::smallint, (a.metadata->>'origen_erp_sucursal_id')::smallint,
         (r.x->>'cantidad')::numeric * coalesce(e.factor, 1), coalesce(e.decidido_at, e.recibido_at, e.devuelto_at)
  FROM envio_linea e
  JOIN approval_requests a ON a.id = e.request_id
  CROSS JOIN LATERAL jsonb_array_elements(e.detalle->'renglones') WITH ORDINALITY r(x, k)
  WHERE e.estado = 'devuelta_recibida' AND jsonb_typeof(e.detalle->'renglones') = 'array'
    AND a.metadata->>'origen_erp_sucursal_id' ~ '^\d+$' AND a.metadata->>'erp_sucursal_id' ~ '^\d+$'
    AND (r.x->>'cantidad') ~ '^\d+(\.\d+)?$';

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

CREATE OR REPLACE FUNCTION public.inv_comparar(p_fecha date DEFAULT NULL::date)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_fecha date := coalesce(p_fecha, (now() AT TIME ZONE 'America/El_Salvador')::date - 1); v_n int;
BEGIN
  IF (SELECT inicio_at FROM inv_estado WHERE id) IS NULL THEN
    RETURN json_build_object('hecho', false, 'motivo', 'sin saldo inicial todavía');
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _inv_cmp (erp_sucursal_id smallint, product_id int, lote_id bigint, vencidos boolean,
                                            portal numeric, espejo numeric, dif numeric, dif_prod numeric, en_generico boolean, lote text) ON COMMIT DROP;
  TRUNCATE _inv_cmp;
  WITH p AS (
    SELECT erp_sucursal_id, product_id, lote_key lk, max(lote_id) lote_id, vencidos, sum(existencia) x
      FROM inv_saldos GROUP BY 1, 2, 3, 5
  ),
  e AS (
    SELECT e.erp_sucursal_id, e.product_id, coalesce(e.lote_id, 0) lk, max(e.lote_id) lote_id, e.vencidos, sum(e.existencia) x
      FROM inv_espejo() e GROUP BY 1, 2, 3, 5
  ),
  j AS (
    SELECT coalesce(p.erp_sucursal_id, e.erp_sucursal_id) erp_sucursal_id, coalesce(p.product_id, e.product_id) product_id,
           coalesce(p.lote_id, e.lote_id) lote_id, coalesce(p.vencidos, e.vencidos) vencidos,
           coalesce(p.x, 0) portal, coalesce(e.x, 0) espejo
      FROM p FULL JOIN e ON e.erp_sucursal_id = p.erp_sucursal_id AND e.product_id = p.product_id AND e.lk = p.lk AND e.vencidos = p.vencidos
  )
  INSERT INTO _inv_cmp
  SELECT j.erp_sucursal_id, j.product_id, j.lote_id, j.vencidos, j.portal, j.espejo, j.portal - j.espejo,
         sum(j.portal - j.espejo) OVER (PARTITION BY j.erp_sucursal_id, j.product_id, j.vencidos),
         coalesce(l.en_generico, false), l.lote
    FROM j LEFT JOIN lotes l ON l.id = j.lote_id
   WHERE j.portal <> 0 OR j.espejo <> 0;

  DELETE FROM inv_diferencias WHERE fecha = v_fecha AND estado = 'abierta';
  INSERT INTO inv_diferencias (fecha, erp_sucursal_id, product_id, lote_id, vencidos, portal, espejo, diferencia, diferencia_producto, causa)
  SELECT v_fecha, c.erp_sucursal_id, c.product_id, c.lote_id, c.vencidos, c.portal, c.espejo, c.dif, c.dif_prod,
         CASE WHEN abs(c.dif_prod) < 0.0001 THEN 'reparto_entre_lotes'
              WHEN c.lote_id IS NULL THEN 'venta_sin_lote'
              WHEN c.en_generico OR c.lote = 'INICIAL' THEN 'generico'
              WHEN EXISTS (SELECT 1 FROM inv_movimientos s
                            WHERE s.tipo = 'traslado_salida' AND s.product_id = c.product_id AND s.ocurrido_at >= now() - interval '15 days'
                              AND NOT EXISTS (SELECT 1 FROM inv_movimientos r WHERE r.ref_tabla = s.ref_tabla AND r.ref_id = s.ref_id
                                                AND r.renglon = s.renglon AND r.tipo = 'traslado_entrada'))
                THEN 'traslado_en_camino'
              ELSE 'sin_explicar' END
    FROM _inv_cmp c
   WHERE abs(c.dif) > 0.0001
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  INSERT INTO inv_cuadre (fecha, erp_sucursal_id, productos, productos_cuadran, lotes, lotes_cuadran, unidades_portal, unidades_espejo, unidades_desvio)
  SELECT v_fecha, c.erp_sucursal_id,
         count(DISTINCT (c.product_id, c.vencidos)),
         count(DISTINCT (c.product_id, c.vencidos)) FILTER (WHERE abs(c.dif_prod) < 0.0001),
         count(*), count(*) FILTER (WHERE abs(c.dif) < 0.0001),
         sum(c.portal), sum(c.espejo),
         (SELECT coalesce(sum(abs(z.d)), 0) FROM (SELECT DISTINCT c2.product_id, c2.vencidos, c2.dif_prod d FROM _inv_cmp c2
                                                  WHERE c2.erp_sucursal_id = c.erp_sucursal_id) z)
    FROM _inv_cmp c GROUP BY c.erp_sucursal_id
  ON CONFLICT (fecha, erp_sucursal_id) DO UPDATE SET
    productos = EXCLUDED.productos, productos_cuadran = EXCLUDED.productos_cuadran, lotes = EXCLUDED.lotes,
    lotes_cuadran = EXCLUDED.lotes_cuadran, unidades_portal = EXCLUDED.unidades_portal,
    unidades_espejo = EXCLUDED.unidades_espejo, unidades_desvio = EXCLUDED.unidades_desvio;

  -- Volver a juzgar (2026-12-18): una diferencia «sin explicar» de un día
  -- anterior llegó tarde si los movimientos anotados DESPUÉS de ese cierre
  -- —pero ocurridos antes— suman exactamente lo que le faltaba al portal
  -- (diferencia = portal − espejo, así que la suma tardía es su opuesto) y
  -- hoy ese producto cuadra. Si no suman justo, sigue abierta: el portal no
  -- dice que la explica sin probarlo (revisión, 2026-12-18).
  -- Pasó con un traslado recibido el 16-dic que entró el 17 (442 renglones).
  UPDATE inv_diferencias d
     SET estado = 'explicada', causa = 'llego_tarde', revisada_at = now(),
         nota = 'Los movimientos anotados después del cierre suman exactamente la diferencia.'
    FROM (SELECT d2.id, coalesce(sum(m.unidades), 0) tarde
            FROM inv_diferencias d2
            LEFT JOIN inv_movimientos m
              ON m.erp_sucursal_id = d2.erp_sucursal_id AND m.product_id = d2.product_id AND m.vencidos = d2.vencidos
             AND m.created_at > d2.created_at AND m.ocurrido_at < d2.created_at
           WHERE d2.estado = 'abierta' AND d2.causa IN ('sin_explicar', 'traslado_en_camino')
             AND d2.fecha < v_fecha AND d2.fecha >= v_fecha - 14
           GROUP BY d2.id) t
   WHERE d.id = t.id
     AND abs(t.tarde + d.diferencia_producto) < 0.0001 AND abs(t.tarde) > 0.0001
     AND NOT EXISTS (SELECT 1 FROM _inv_cmp c WHERE c.erp_sucursal_id = d.erp_sucursal_id AND c.product_id = d.product_id
                        AND c.vencidos = d.vencidos AND abs(c.dif_prod) > 0.0001);

  -- Retención: las diferencias viejas se borran; el kardex no.
  DELETE FROM inv_diferencias WHERE fecha < v_fecha - 180;
  RETURN json_build_object('hecho', true, 'fecha', v_fecha, 'diferencias', v_n);
END $function$;
