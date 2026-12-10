SET lock_timeout = '5s';
-- Retiros (paso 7 de lotes, 2026-12-10): de un lote, dónde está cada unidad,
-- por dónde viajó y a quién se vendió. Lo pide un retiro sanitario: bloquear
-- el lote, recogerlo de cada sucursal y avisar a quien lo compró.
--   donde     → existencia por sucursal (impresa o calculada, como Vencimientos)
--   traslados → `lote_traslados` (pedidos, entre sucursales, reparto de compras)
--   ventas    → `sales_invoice_items` con ese lote; el ERP une lotes con «_»
--               («A_B»), así que se busca el lote dentro de esa lista.
-- Los nombres de los clientes sólo los ve quien puede ver Clientes.

CREATE OR REPLACE FUNCTION public.lote_rastreo_json(p_lote_id bigint)
RETURNS json LANGUAGE plpgsql STABLE
SET search_path = public, extensions AS $$
DECLARE l lotes%ROWTYPE; ve_clientes boolean;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO l FROM lotes WHERE id = p_lote_id;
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
END $$;
REVOKE EXECUTE ON FUNCTION public.lote_rastreo_json(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lote_rastreo_json(bigint) TO authenticated, service_role;
