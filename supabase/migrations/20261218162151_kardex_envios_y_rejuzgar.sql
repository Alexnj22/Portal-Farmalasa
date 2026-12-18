SET lock_timeout = '5s';

-- Kardex en sombra, dos arreglos de revisión (2026-12-18):
--
-- A. El cierre nocturno juzgaba con lo que había llegado hasta ese momento.
--    Un traslado recibido el 16-dic que entró al portal el 17 dejó 372
--    diferencias «sin explicar» el 16 que al día siguiente ya no existían.
--    Ahora `inv_comparar` vuelve a juzgar las abiertas de los 14 días previos:
--    si hoy ese producto cuadra y un movimiento anotado después del cierre
--    (pero ocurrido antes) lo explica, queda «explicada · llegó tarde».
--
-- B. Los envíos de Bodega a una sucursal (`envio_linea`) no entraban al
--    kardex: ~120 en 30 días. Ahora son un viaje más en `lote_traslados`
--    (fuente 'envio'; y 'envio_vuelta' si la sucursal lo devolvió), y
--    `inv_alimentar` los cuenta al enviarse y al recibirse.
ALTER TABLE public.lote_traslados DROP CONSTRAINT IF EXISTS lote_traslados_fuente_check;
ALTER TABLE public.lote_traslados ADD CONSTRAINT lote_traslados_fuente_check
  CHECK (fuente = ANY (ARRAY['pedido', 'sucursal', 'compra', 'envio', 'envio_vuelta']));
ALTER TABLE public.inv_diferencias DROP CONSTRAINT IF EXISTS inv_diferencias_causa_check;
ALTER TABLE public.inv_diferencias ADD CONSTRAINT inv_diferencias_causa_check
  CHECK (causa = ANY (ARRAY['reparto_entre_lotes', 'generico', 'venta_sin_lote', 'traslado_en_camino', 'sin_explicar', 'llego_tarde']));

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
  INSERT INTO _tr
  SELECT 'envio', e.id::text, r.k::int, e.erp_product_id, lote_normal(coalesce(r.x->>'lote', '')),
         (a.metadata->>'origen_erp_sucursal_id')::smallint, (a.metadata->>'erp_sucursal_id')::smallint,
         (r.x->>'cantidad')::numeric * coalesce(e.factor, 1), e.enviado_at
  FROM envio_linea e
  JOIN approval_requests a ON a.id = e.request_id
  CROSS JOIN LATERAL jsonb_array_elements(e.detalle->'renglones') WITH ORDINALITY r(x, k)
  WHERE e.estado IN ('enviada', 'aceptada', 'devuelta_recibida') AND e.enviado_at IS NOT NULL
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

CREATE OR REPLACE FUNCTION public.inv_alimentar(p_completo boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ini timestamptz; v_ult timestamptz; v_desde timestamptz; v_n int; v_ahora timestamptz := clock_timestamp();
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('inv_alimentar')) THEN
    RETURN json_build_object('hecho', false, 'motivo', 'otra corrida en curso');
  END IF;
  SELECT inicio_at, ultima_corrida_at INTO v_ini, v_ult FROM inv_estado WHERE id FOR UPDATE;

  IF v_ini IS NULL THEN
    IF NOT p_completo THEN RETURN json_build_object('hecho', false, 'motivo', 'sin saldo inicial todavía'); END IF;
    PERFORM lotes_al_dia();
    INSERT INTO inv_movimientos (ocurrido_at, erp_sucursal_id, product_id, lote_id, vencidos, tipo, unidades, ref_tabla, ref_id, renglon)
    SELECT v_ahora, e.erp_sucursal_id, e.product_id, e.lote_id, e.vencidos, 'inicial', e.existencia, 'inicial', 'inicio', 0
      FROM inv_espejo() e WHERE e.existencia <> 0;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    UPDATE inv_estado SET inicio_at = v_ahora, ultima_corrida_at = v_ahora, ultima_completa_at = v_ahora WHERE id;
    RETURN json_build_object('hecho', true, 'inicial', v_n);
  END IF;

  v_desde := CASE WHEN p_completo THEN v_ini ELSE greatest(v_ini, coalesce(v_ult, v_ini) - interval '2 hours') END;

  CREATE TEMP TABLE IF NOT EXISTS _inv_obj (tipo text, ref_tabla text, ref_id text, renglon bigint, erp_sucursal_id smallint,
                                            product_id int, lote_id bigint, vencidos boolean, unidades numeric, ocurrido_at timestamptz) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _inv_refs (ref_tabla text, ref_id text) ON COMMIT DROP;
  TRUNCATE _inv_obj; TRUNCATE _inv_refs;

  -- Ventas: las facturas que llegaron desde el inicio. Una factura que deja de
  -- contar como venta queda sin objetivo y se devuelve (venta_anulada).
  -- venta-a-mano: no, usa venta_valida.
  INSERT INTO _inv_refs
  SELECT 'venta', s.id::text FROM sales_invoices s
   WHERE s.created_at >= v_ini AND (p_completo OR s.created_at >= v_desde OR s.updated_at >= v_desde);
  INSERT INTO _inv_obj
  SELECT 'venta', 'venta', s.id::text, coalesce(it.linea_num::bigint, it.id), m.erp_sucursal_id::smallint, it.erp_product_id,
         l.id, false, -(it.cantidad * coalesce(it.factor_unidades, 1)), s.created_at
    FROM _inv_refs r
    JOIN sales_invoices s ON r.ref_tabla = 'venta' AND s.id = r.ref_id::bigint
    JOIN sales_invoice_items it ON it.invoice_id = s.id
    JOIN erp_sucursal_map m ON m.branch_id = s.branch_id
    LEFT JOIN lotes l ON l.product_id = it.erp_product_id AND l.lote = lote_normal(it.lote)
   WHERE venta_valida(s.estado) AND it.erp_product_id IS NOT NULL AND it.cantidad <> 0;

  -- Compras cargadas en el portal: entran al lugar de la carga.
  INSERT INTO _inv_obj
  SELECT 'compra', 'compra', e.registro_id::text, e.k, e.lugar, e.product_id, l.id, false, e.unidades, e.cargado_at
    FROM lotes_entradas_de_compras() e
    LEFT JOIN lotes l ON l.product_id = e.product_id AND l.lote = e.lote
   WHERE e.cargado_at >= v_desde AND e.unidades <> 0
     -- Las que traen unidades apartadas entran completas más abajo (compra_erroneo).
     AND NOT EXISTS (SELECT 1 FROM compra_registro c WHERE c.id = e.registro_id AND c.tipo = 'erroneo');
  INSERT INTO _inv_refs SELECT DISTINCT 'compra', ref_id FROM _inv_obj WHERE ref_tabla = 'compra';

  -- Traslados por lote: sale del origen al enviarse; entra al destino cuando
  -- se recibe (pedido: la línea recibida; entre sucursales: el recibido; lo
  -- que la compra repartió directo entra al enviarse).
  CREATE TEMP TABLE IF NOT EXISTS _inv_tr ON COMMIT DROP AS
    SELECT t.*, NULL::timestamptz recibido_at FROM lote_traslados t WITH NO DATA;
  TRUNCATE _inv_tr;
  INSERT INTO _inv_tr
  SELECT t.*, CASE t.fuente
                WHEN 'compra' THEN t.enviado_at
                WHEN 'pedido' THEN (SELECT coalesce(p.recibido_at, p.updated_at) FROM pedido_traslado_linea p
                                     WHERE p.id = t.fuente_id::uuid AND p.estado = 'recibida')
                WHEN 'sucursal' THEN (SELECT coalesce(nullif(a.metadata->'erp_recibido'->>'at', '')::timestamptz, a.updated_at)
                                        FROM approval_requests a WHERE a.id = t.fuente_id::uuid AND a.metadata ? 'erp_recibido')
                WHEN 'envio' THEN (SELECT coalesce(e.recibido_at, e.decidido_at) FROM envio_linea e
                                    WHERE e.id = t.fuente_id::uuid AND e.estado IN ('aceptada', 'devuelta_recibida'))
                WHEN 'envio_vuelta' THEN (SELECT e.devuelto_at FROM envio_linea e
                                           WHERE e.id = t.fuente_id::uuid AND e.estado = 'devuelta_recibida')
              END
    FROM lote_traslados t
   -- También lo que iba en camino al arrancar: su salida ya estaba en el saldo
   -- inicial del origen, pero su entrada cae después y hay que contarla.
   WHERE t.enviado_at >= v_ini - interval '60 days' AND t.unidades <> 0
     AND (t.fuente = 'compra' OR t.fuente_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
     AND (p_completo OR t.updated_at >= v_desde OR t.enviado_at >= v_ahora - interval '10 days');
  INSERT INTO _inv_refs SELECT DISTINCT 'traslado', fuente || ':' || fuente_id FROM _inv_tr;
  INSERT INTO _inv_obj
  SELECT 'traslado_salida', 'traslado', t.fuente || ':' || t.fuente_id, t.renglon, t.desde, t.product_id, t.lote_id, false, -t.unidades, t.enviado_at
    FROM _inv_tr t WHERE t.enviado_at >= v_ini
  UNION ALL
  SELECT 'traslado_entrada', 'traslado', t.fuente || ':' || t.fuente_id, t.renglon, t.hacia, t.product_id, t.lote_id, false, t.unidades, t.recibido_at
    FROM _inv_tr t WHERE t.recibido_at >= v_ini;

  -- Cargas y descargas aprobadas y aplicadas.
  INSERT INTO _inv_obj
  SELECT CASE a.type WHEN 'INVENTORY_LOAD_REQUEST' THEN 'carga' ELSE 'descarga' END, 'solicitud', a.id::text, i.k,
         (a.metadata->>'erp_sucursal_id')::smallint, (i.x->>'erp_product_id')::int, l.id,
         coalesce((a.metadata->>'origen_vencidos')::boolean, false),
         CASE a.type WHEN 'INVENTORY_LOAD_REQUEST' THEN 1 ELSE -1 END
           * (i.x->>'cantidad')::numeric * coalesce(nullif(i.x->>'factor', '')::numeric, 1),
         (a.metadata->'erp_aplicado'->>'at')::timestamptz
    FROM approval_requests a
    CROSS JOIN LATERAL jsonb_array_elements(a.metadata->'items') WITH ORDINALITY i(x, k)
    LEFT JOIN lotes l ON l.product_id = (i.x->>'erp_product_id')::int
                     AND l.lote = lote_normal(coalesce(i.x->>'numero_lote', i.x->>'lote'))
   WHERE a.type IN ('INVENTORY_LOAD_REQUEST', 'INVENTORY_DISCARD_REQUEST') AND a.status = 'APPROVED'
     AND jsonb_typeof(a.metadata->'items') = 'array' AND a.metadata->>'erp_sucursal_id' ~ '^\d+$'
     AND a.metadata->'erp_aplicado'->>'at' IS NOT NULL
     AND (a.metadata->'erp_aplicado'->>'at')::timestamptz >= v_desde
     AND i.x->>'erp_product_id' ~ '^\d+$' AND (i.x->>'cantidad') ~ '^\d+(\.\d+)?$';
  INSERT INTO _inv_refs SELECT DISTINCT 'solicitud', ref_id FROM _inv_obj WHERE ref_tabla = 'solicitud';

  -- Conteos: lo que de verdad se ajustó (la línea hecha y comprobada).
  INSERT INTO _inv_refs
  SELECT 'conteo', c.id::text FROM conteo_caja_movimiento c
   WHERE c.updated_at >= CASE WHEN p_completo THEN v_ini ELSE v_desde END;
  INSERT INTO _inv_obj
  SELECT 'conteo', 'conteo', c.id::text, i.k, m.erp_sucursal_id::smallint, c.erp_product_id, l.id, c.is_vencidos,
         (i.x->>'unidades')::numeric, coalesce(nullif(c.resultado->>'at', '')::timestamptz, c.updated_at)
    FROM _inv_refs r
    JOIN conteo_caja_movimiento c ON r.ref_tabla = 'conteo' AND c.id = r.ref_id::uuid
    JOIN conteos_inventario ci ON ci.id = c.conteo_id
    JOIN erp_sucursal_map m ON m.branch_id = ci.branch_id
    CROSS JOIN LATERAL jsonb_array_elements(c.lineas) WITH ORDINALITY i(x, k)
    LEFT JOIN lotes l ON l.product_id = c.erp_product_id AND l.lote = lote_normal(coalesce(i.x->>'lote', ''))
   WHERE jsonb_typeof(c.lineas) = 'array' AND (i.x->>'hecho') = 'true' AND (i.x->>'incierto') IS DISTINCT FROM 'true'
     AND (i.x->>'unidades') ~ '^-?\d+(\.\d+)?$' AND (i.x->>'unidades')::numeric <> 0
     AND coalesce(nullif(c.resultado->>'at', '')::timestamptz, c.updated_at) >= v_ini;

  -- De aquí para abajo son tablas chicas: se recalculan enteras desde el
  -- inicio en cada corrida, y lo ya escrito entra siempre a la comparación.
  INSERT INTO _inv_refs
  SELECT DISTINCT ref_tabla, ref_id FROM inv_movimientos
   WHERE ref_tabla IN ('venta_previa', 'a_vencidos', 'compra_erroneo', 'erroneo', 'faltante', 'devolucion_pedido');

  -- Una venta de ANTES del saldo inicial que se anula después: vuelve.
  INSERT INTO _inv_obj
  SELECT CASE WHEN venta_valida(s.estado) THEN 'venta' ELSE 'venta_anulada' END, 'venta_previa', s.id::text,
         coalesce(it.linea_num::bigint, it.id), m.erp_sucursal_id::smallint, it.erp_product_id, l.id, false,
         CASE WHEN venta_valida(s.estado) THEN -1 ELSE 1 END * it.cantidad * coalesce(it.factor_unidades, 1), z.hasta
    FROM (SELECT g.invoice_id, (array_agg(g.valor_anterior ORDER BY g.id))[1] antes, max(g.detected_at) hasta
            FROM sales_invoice_changelog g WHERE g.detected_at >= v_ini AND g.campo = 'estado' GROUP BY 1) z
    JOIN sales_invoices s ON s.id = z.invoice_id AND s.created_at < v_ini
    JOIN sales_invoice_items it ON it.invoice_id = s.id
    JOIN erp_sucursal_map m ON m.branch_id = s.branch_id
    LEFT JOIN lotes l ON l.product_id = it.erp_product_id AND l.lote = lote_normal(it.lote)
   WHERE venta_valida(z.antes) <> venta_valida(s.estado) AND it.erp_product_id IS NOT NULL AND it.cantidad <> 0;

  -- Bodega: del estante a vencidos y de vuelta. La vuelta la cuenta la fila
  -- «al_estante»; el envío que esa vuelta cerró lleva su mismo traslado y no
  -- se cuenta otra vez.
  INSERT INTO _inv_obj
  SELECT 'vencido', 'a_vencidos', b.id::text, t.renglon, 6, b.erp_product_id, l.id, p.vencidos,
         CASE WHEN p.vencidos = t.a_vencidos THEN 1 ELSE -1 END * b.unidades, t.at
    FROM bodega_a_vencidos b
    LEFT JOIN lotes l ON l.product_id = b.erp_product_id AND l.lote = lote_normal(coalesce(b.lote, ''))
    CROSS JOIN LATERAL (
      SELECT 1 renglon, true a_vencidos, b.created_at at
       WHERE b.sentido = 'a_vencidos' AND b.estado IN ('en_vencidos', 'devolviendo', 'devuelto')
      UNION ALL
      SELECT 2, false, b.devuelto_at
       WHERE b.estado = 'devuelto' AND (b.sentido = 'al_estante' OR NOT EXISTS (
               SELECT 1 FROM bodega_a_vencidos v WHERE v.sentido = 'al_estante' AND v.devuelto_traslado_id = b.devuelto_traslado_id))
    ) t
    CROSS JOIN (VALUES (false), (true)) p(vencidos)
   WHERE t.at >= v_ini AND b.unidades <> 0;

  -- Compra con unidades apartadas para el proveedor: su renglón no está en
  -- `lotes_entradas_de_compras` y entra aquí, completo.
  INSERT INTO _inv_obj
  SELECT 'compra', 'compra_erroneo', c.id::text, i.k, 6, c.erp_product_id, l.id, false, i.u, c.cargado_at
    FROM compra_registro c
    CROSS JOIN LATERAL (
      SELECT x->>'lote' lote, nullif(x->>'unidades', '')::numeric u, k
        FROM jsonb_array_elements(coalesce(c.lotes, '[]')) WITH ORDINALITY t(x, k)
      UNION ALL SELECT c.lote, c.unidades, 1 WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
    ) i
    LEFT JOIN lotes l ON l.product_id = c.erp_product_id AND l.lote = lote_normal(coalesce(i.lote, ''))
   WHERE c.tipo = 'erroneo' AND c.uso = 'venta' AND c.erp_product_id IS NOT NULL AND c.cargado_at >= v_ini AND i.u <> 0;

  -- Lo apartado: va a vencidos, vuelve si no era error, y sale con la nota de crédito.
  INSERT INTO _inv_obj
  SELECT t.tipo, 'erroneo', e.id::text, t.renglon, 6, e.product_id, l.id, t.vencidos, t.signo * e.unidades, t.at
    FROM compra_renglon_erroneo e
    LEFT JOIN lotes l ON l.product_id = e.product_id AND l.lote = lote_normal(coalesce(e.numero_lote, ''))
    CROSS JOIN LATERAL (VALUES
      ('vencido', 1, false, -1, e.en_vencidos_at),
      ('vencido', 1, true, 1, e.en_vencidos_at),
      ('vencido', 2, true, -1, CASE WHEN e.estado = 'deshecho' THEN e.deshecho_at END),
      ('vencido', 2, false, 1, CASE WHEN e.estado = 'deshecho' THEN e.deshecho_at END),
      ('devolucion_proveedor', 3, e.en_vencidos_at IS NOT NULL, -1,
       CASE WHEN e.estado = 'salio' THEN coalesce(nullif(e.salida->>'at', '')::timestamptz, e.updated_at) END)
    ) t(tipo, renglon, vencidos, signo, at)
   WHERE t.at >= v_ini AND e.product_id IS NOT NULL AND e.unidades <> 0;

  -- Lo facturado que nunca llegó: entró con la compra y sale con su nota de crédito.
  INSERT INTO _inv_obj
  SELECT 'devolucion_proveedor', 'faltante', f.id::text, 1, 6, c.erp_product_id, l.id, false, -f.faltan, t.at
    FROM compra_por_llegar f
    JOIN compra_registro c ON c.id = f.registro_id
    CROSS JOIN LATERAL (SELECT coalesce(nullif(f.salida->>'at', '')::timestamptz, f.cambiado_at, f.updated_at) at) t
    LEFT JOIN lotes l ON l.product_id = c.erp_product_id AND l.lote = lote_normal(coalesce(c.lote, ''))
   WHERE f.estado = 'nota_credito' AND f.salida IS NOT NULL AND t.at >= v_ini AND f.faltan <> 0 AND c.erp_product_id IS NOT NULL;

  -- Diferencias de un pedido que se arreglan con un traslado entre Bodega y la sucursal.
  INSERT INTO _inv_obj
  SELECT t.tipo, 'devolucion_pedido', d.id::text, r.k, t.lugar::smallint, d.erp_product_id, l.id, false,
         t.signo * (r.x->>'cantidad')::numeric
           * coalesce(pp.unidades, nullif(substring(d.detalle->>'presentacion' from '\((\d+)\)\s*$'), '')::numeric, 1), t.at
    FROM pedido_devolucion d
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d.detalle->'renglones') = 'array' THEN d.detalle->'renglones' ELSE '[]' END)
               WITH ORDINALITY r(x, k)
    LEFT JOIN producto_presentaciones pp ON d.detalle->>'id_presentacion_erp' ~ '^\d+$' AND pp.id_prp = (d.detalle->>'id_presentacion_erp')::bigint
    LEFT JOIN lotes l ON l.product_id = d.erp_product_id AND l.lote = lote_normal(coalesce(r.x->>'lote', ''))
    CROSS JOIN LATERAL (VALUES
      ('traslado_salida', d.detalle->>'erp_sucursal_origen', -1, d.enviado_at),
      ('traslado_entrada', d.detalle->>'erp_sucursal_destino', 1, CASE WHEN d.estado = 'recibida' THEN d.recibido_at END)
    ) t(tipo, lugar, signo, at)
   WHERE d.estado IN ('enviada', 'recibida') AND d.enviado_at >= v_ini - interval '60 days' AND t.at >= v_ini
     AND t.lugar ~ '^\d+$' AND (r.x->>'cantidad') ~ '^\d+(\.\d+)?$' AND (r.x->>'cantidad')::numeric <> 0;

  INSERT INTO _inv_refs SELECT DISTINCT ref_tabla, ref_id FROM _inv_obj
   WHERE ref_tabla IN ('venta_previa', 'a_vencidos', 'compra_erroneo', 'erroneo', 'faltante', 'devolucion_pedido');

  -- En la corrida completa, también lo ya escrito cuya fuente desapareció.
  IF p_completo THEN
    INSERT INTO _inv_refs SELECT DISTINCT ref_tabla, ref_id FROM inv_movimientos WHERE ref_tabla <> 'inicial';
  END IF;

  WITH refs AS (SELECT DISTINCT ref_tabla, ref_id FROM _inv_refs),
  obj AS (
    SELECT ref_tabla, ref_id, renglon, erp_sucursal_id, product_id, coalesce(lote_id, 0) lk, max(lote_id) lote_id, vencidos,
           sum(unidades) u, min(tipo) tipo, max(ocurrido_at) ocurrido_at
      FROM _inv_obj GROUP BY 1, 2, 3, 4, 5, 6, 8
  ),
  ya AS (
    SELECT m.ref_tabla, m.ref_id, m.renglon, m.erp_sucursal_id, m.product_id, coalesce(m.lote_id, 0) lk, max(m.lote_id) lote_id, m.vencidos,
           sum(m.unidades) u
      FROM inv_movimientos m JOIN refs r ON r.ref_tabla = m.ref_tabla AND r.ref_id = m.ref_id
     GROUP BY 1, 2, 3, 4, 5, 6, 8
  ),
  d AS (
    SELECT coalesce(o.ref_tabla, y.ref_tabla) ref_tabla, coalesce(o.ref_id, y.ref_id) ref_id, coalesce(o.renglon, y.renglon) renglon,
           coalesce(o.erp_sucursal_id, y.erp_sucursal_id) erp_sucursal_id, coalesce(o.product_id, y.product_id) product_id,
           coalesce(o.lote_id, y.lote_id) lote_id, coalesce(o.vencidos, y.vencidos) vencidos,
           coalesce(o.u, 0) - coalesce(y.u, 0) delta, o.u obj_u, o.tipo, o.ocurrido_at
      FROM obj o FULL JOIN ya y
        ON y.ref_tabla = o.ref_tabla AND y.ref_id = o.ref_id AND y.renglon = o.renglon AND y.erp_sucursal_id = o.erp_sucursal_id
       AND y.product_id = o.product_id AND y.lk = o.lk AND y.vencidos = o.vencidos
  )
  INSERT INTO inv_movimientos (ocurrido_at, erp_sucursal_id, product_id, lote_id, vencidos, tipo, unidades, ref_tabla, ref_id, renglon)
  SELECT CASE WHEN d.obj_u IS NOT NULL AND sign(d.delta) = sign(d.obj_u) THEN coalesce(d.ocurrido_at, v_ahora) ELSE v_ahora END,
         d.erp_sucursal_id, d.product_id, d.lote_id, d.vencidos,
         CASE WHEN d.obj_u IS NOT NULL AND sign(d.delta) = sign(d.obj_u) THEN d.tipo
              WHEN d.ref_tabla = 'venta' THEN 'venta_anulada'
              ELSE 'correccion' END,
         d.delta, d.ref_tabla, d.ref_id, d.renglon
    FROM d WHERE abs(d.delta) > 0.0001;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE inv_estado SET ultima_corrida_at = v_ahora,
         ultima_completa_at = CASE WHEN p_completo THEN v_ahora ELSE ultima_completa_at END
   WHERE id;
  RETURN json_build_object('hecho', true, 'completo', p_completo, 'movimientos', v_n,
                           'ms', round(extract(epoch FROM clock_timestamp() - v_ahora) * 1000));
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
  -- anterior que hoy ya no existe, y que un movimiento anotado DESPUÉS de ese
  -- cierre —pero ocurrido antes— explica, llegó tarde: no era una diferencia.
  -- Pasó con un traslado recibido el 16-dic que entró el 17 (442 renglones).
  UPDATE inv_diferencias d
     SET estado = 'explicada', causa = 'llego_tarde', revisada_at = now(),
         nota = 'Un movimiento anotado después del cierre la explica.'
   WHERE d.estado = 'abierta' AND d.causa IN ('sin_explicar', 'traslado_en_camino')
     AND d.fecha < v_fecha AND d.fecha >= v_fecha - 14
     AND NOT EXISTS (SELECT 1 FROM _inv_cmp c WHERE c.erp_sucursal_id = d.erp_sucursal_id AND c.product_id = d.product_id
                        AND c.vencidos = d.vencidos AND abs(c.dif_prod) > 0.0001)
     AND EXISTS (SELECT 1 FROM inv_movimientos m WHERE m.erp_sucursal_id = d.erp_sucursal_id AND m.product_id = d.product_id
                    AND m.created_at > d.created_at AND m.ocurrido_at < d.created_at);

  -- Retención: las diferencias viejas se borran; el kardex no.
  DELETE FROM inv_diferencias WHERE fecha < v_fecha - 180;
  RETURN json_build_object('hecho', true, 'fecha', v_fecha, 'diferencias', v_n);
END $function$;
