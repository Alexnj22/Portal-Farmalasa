SET lock_timeout = '5s';

DO $g$ BEGIN
  IF md5(pg_get_functiondef('public.inv_alimentar(boolean)'::regprocedure)) <> 'd0cd982fe20416df6a12bb2b3f0ed8a8' THEN
    RAISE EXCEPTION 'inv_alimentar cambió desde que se preparó esto: hay que rehacerlo';
  END IF;
END $g$;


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
   -- `updated_at` tiene índice y `created_at` no: sin esta línea recorría todas
   -- las facturas en cada corrida. Una factura nueva puede quedar con
   -- `updated_at` hasta 3 minutos ANTES que `created_at`; por eso los 10.
   WHERE s.updated_at >= v_desde - interval '10 minutes'
     AND s.created_at >= v_ini AND (p_completo OR s.created_at >= v_desde OR s.updated_at >= v_desde);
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
  -- Leerlas todas cuesta lo mismo haya o no una nueva: sin cargas en la ventana, no se leen.
  IF EXISTS (SELECT 1 FROM compra_registro c WHERE c.cargado_at >= v_desde) THEN
  INSERT INTO _inv_obj
  SELECT 'compra', 'compra', e.registro_id::text, e.k, e.lugar, e.product_id, l.id, false, e.unidades, e.cargado_at
    FROM lotes_entradas_de_compras() e
    LEFT JOIN lotes l ON l.product_id = e.product_id AND l.lote = e.lote
   WHERE e.cargado_at >= v_desde AND e.unidades <> 0
     -- Las que traen unidades apartadas entran completas más abajo (compra_erroneo).
     AND NOT EXISTS (SELECT 1 FROM compra_registro c WHERE c.id = e.registro_id AND c.tipo = 'erroneo');
  INSERT INTO _inv_refs SELECT DISTINCT 'compra', ref_id FROM _inv_obj WHERE ref_tabla = 'compra';
  END IF;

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

  -- Conteos: lo que de verdad se ajustó (la línea hecha y comprobada). Manda
  -- `movido`: si algo se vendió entre contar y ajustar, se mueve menos de lo
  -- pedido, o nada. Los ajustes viejos no lo traen y usan lo pedido.
  INSERT INTO _inv_refs
  SELECT 'conteo', c.id::text FROM conteo_caja_movimiento c
   WHERE c.updated_at >= CASE WHEN p_completo THEN v_ini ELSE v_desde END;
  INSERT INTO _inv_obj
  SELECT 'conteo', 'conteo', c.id::text, i.k, m.erp_sucursal_id::smallint, c.erp_product_id, l.id, c.is_vencidos,
         q.u, coalesce(nullif(c.resultado->>'at', '')::timestamptz, c.updated_at)
    FROM _inv_refs r
    JOIN conteo_caja_movimiento c ON r.ref_tabla = 'conteo' AND c.id = r.ref_id::uuid
    JOIN conteos_inventario ci ON ci.id = c.conteo_id
    JOIN erp_sucursal_map m ON m.branch_id = ci.branch_id
    CROSS JOIN LATERAL jsonb_array_elements(c.lineas) WITH ORDINALITY i(x, k)
    CROSS JOIN LATERAL (SELECT CASE WHEN i.x->>'movido' ~ '^-?\d+(\.\d+)?$' THEN (i.x->>'movido')::numeric
                                    WHEN i.x->>'unidades' ~ '^-?\d+(\.\d+)?$' THEN (i.x->>'unidades')::numeric END u) q
    LEFT JOIN lotes l ON l.product_id = c.erp_product_id AND l.lote = lote_normal(coalesce(i.x->>'lote', ''))
   WHERE jsonb_typeof(c.lineas) = 'array' AND (i.x->>'hecho') = 'true' AND (i.x->>'incierto') IS DISTINCT FROM 'true'
     AND q.u <> 0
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

REVOKE ALL ON FUNCTION public.inv_alimentar(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inv_alimentar(boolean) TO service_role;
