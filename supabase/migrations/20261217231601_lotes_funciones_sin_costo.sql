SET lock_timeout = '5s';

-- Consecuencia de 20261217231216 (el costo de los lotes no sale por la API):
-- estas dos funciones son INVOKER y leían la fila ENTERA de `lotes`
-- (`%ROWTYPE` / `l.*`), así que como authenticated daban «permission denied».
-- Ninguna usa el costo: se nombran las columnas que sí usan.
CREATE OR REPLACE FUNCTION public.lote_rastreo_json(p_lote_id bigint)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE l record; ve_clientes boolean;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT lo.id, lo.product_id, lo.lote, lo.vence, lo.vineta, lo.proveedor_nombre, lo.primera_entrada,
         lo.bloqueado_at, lo.bloqueo_motivo, lo.en_generico
    INTO l FROM lotes lo WHERE lo.id = p_lote_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'El lote no existe.'; END IF;
  ve_clientes := (SELECT public.auth_has_module_permission('clientes', 'can_view'));
  RETURN json_build_object(
    'lote', json_build_object('id', l.id, 'product_id', l.product_id,
      'nombre', (SELECT nombre FROM products WHERE id = l.product_id),
      'lote', l.lote, 'vence', l.vence, 'vineta', l.vineta, 'proveedor', l.proveedor_nombre,
      'primera_entrada', l.primera_entrada, 'bloqueado', l.bloqueado_at IS NOT NULL,
      'bloqueado_at', l.bloqueado_at, 'bloqueo_motivo', l.bloqueo_motivo),
    'donde', (SELECT coalesce(json_agg(json_build_object('erp_sucursal_id', x.erp_sucursal_id, 'sucursal', m.nombre,
                'es_bodega', m.es_bodega, 'existencia', x.existencia, 'calculada', x.calculada)
              ORDER BY m.es_bodega DESC, m.nombre), '[]'::json)
      FROM (SELECT e.erp_sucursal_id, e.existencia, false calculada FROM lote_existencias e
             WHERE e.lote_id = l.id AND e.existencia > 0 AND NOT l.en_generico
            UNION ALL
            SELECT c.erp_sucursal_id, c.existencia, true FROM lote_existencias_calculadas c
             WHERE c.lote_id = l.id AND c.existencia > 0 AND l.en_generico) x
      JOIN erp_sucursal_map m ON m.erp_sucursal_id = x.erp_sucursal_id),
    'traslados', (SELECT coalesce(json_agg(json_build_object('fuente', t.fuente, 'asignacion', t.asignacion,
                'desde', md.nombre, 'hacia', mh.nombre, 'unidades', t.unidades, 'cuando', t.enviado_at)
              ORDER BY t.enviado_at DESC), '[]'::json)
      FROM lote_traslados t
      LEFT JOIN erp_sucursal_map md ON md.erp_sucursal_id = t.desde
      LEFT JOIN erp_sucursal_map mh ON mh.erp_sucursal_id = t.hacia
      WHERE t.lote_id = l.id),
    'ventas', (SELECT coalesce(json_agg(json_build_object('fecha', v.fecha, 'sucursal', b.name,
                'cliente', CASE WHEN ve_clientes THEN coalesce(c.name, v.cliente) END,
                'customer_id', CASE WHEN ve_clientes THEN v.customer_id END, 'telefono', CASE WHEN ve_clientes THEN c.phone END,
                'unidades', v.unidades, 'documento', v.numero_control)
              ORDER BY v.fecha DESC), '[]'::json)
      FROM (SELECT si.fecha, si.branch_id, si.cliente, si.customer_id, si.numero_control,
                   sum(it.cantidad * coalesce(it.factor_unidades, 1)) unidades
            FROM sales_invoice_items it
            JOIN sales_invoices si ON si.id = it.invoice_id
            WHERE it.erp_product_id = l.product_id
              AND public.venta_valida(si.estado)
              AND (upper(btrim(it.lote)) = l.lote OR l.lote = ANY (string_to_array(upper(btrim(it.lote)), '_')))
            GROUP BY si.id, si.fecha, si.branch_id, si.cliente, si.customer_id, si.numero_control) v
      LEFT JOIN branches b ON b.id = v.branch_id
      LEFT JOIN customers c ON c.id = v.customer_id)
  );
END $function$;

CREATE OR REPLACE FUNCTION public.lotes_buscar_json(p_q text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE q text := upper(btrim(coalesce(p_q, '')));
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF length(q) < 2 THEN RETURN '[]'::json; END IF;
  RETURN (
    WITH prod AS (
      SELECT b.id, b.puntaje FROM public.busqueda_productos(p_q, false, false, false, false) b
      ORDER BY b.puntaje DESC LIMIT 15
    ), cand AS (
      SELECT l.id, l.product_id, l.lote, l.vence, l.proveedor_nombre, l.bloqueado_at, l.bloqueo_motivo, l.en_generico,
             1000::numeric AS orden
        FROM lotes l WHERE l.lote LIKE replace(replace(q, '%', ''), '_', '\_') || '%'
      UNION
      SELECT l.id, l.product_id, l.lote, l.vence, l.proveedor_nombre, l.bloqueado_at, l.bloqueo_motivo, l.en_generico,
             p.puntaje AS orden
        FROM lotes l JOIN prod p ON p.id = l.product_id
    ), con AS (
      SELECT c.id, c.product_id, c.lote, c.vence, c.proveedor_nombre, c.bloqueado_at, c.bloqueo_motivo, c.orden,
        CASE WHEN c.en_generico
          THEN (SELECT coalesce(sum(x.existencia), 0) FROM lote_existencias_calculadas x WHERE x.lote_id = c.id AND x.existencia > 0)
          ELSE (SELECT coalesce(sum(e.existencia), 0) FROM lote_existencias e WHERE e.lote_id = c.id AND e.existencia > 0)
        END AS existencia
      FROM cand c
    )
    SELECT coalesce(json_agg(json_build_object(
        'lote_id', con.id, 'product_id', con.product_id, 'nombre', pr.nombre, 'lote', con.lote, 'vence', con.vence,
        'proveedor', con.proveedor_nombre, 'existencia', con.existencia,
        'bloqueado', con.bloqueado_at IS NOT NULL, 'bloqueo_motivo', con.bloqueo_motivo)
      ORDER BY con.orden DESC, (con.existencia > 0) DESC, con.vence DESC NULLS LAST), '[]'::json)
    FROM (SELECT * FROM con ORDER BY orden DESC, (existencia > 0) DESC, vence DESC NULLS LAST LIMIT 60) con
    JOIN products pr ON pr.id = con.product_id
  );
END $function$;
