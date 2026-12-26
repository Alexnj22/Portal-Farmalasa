-- Lo que se movió de un lote mientras se contaba. Como función SQL con SET no
-- veía las fechas y leía toda la historia del producto: 58,186 bloques contra
-- 377 (2026-12-24). Se llama una vez por producto contado. El cuerpo no cambia.
SET lock_timeout = '5s';
CREATE OR REPLACE FUNCTION public.conteo_movimientos(p_branch bigint, p_producto integer, p_lote text, p_desde timestamp with time zone, p_hasta timestamp with time zone)
 RETURNS TABLE(cuando timestamp with time zone, unidades numeric, es_venta boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  SELECT (s.fecha + s.hora) AT TIME ZONE 'America/El_Salvador', -(it.cantidad * coalesce(it.factor_unidades, 1))::numeric, true
    FROM sales_invoices s JOIN sales_invoice_items it ON it.invoice_id = s.id
   WHERE s.branch_id = p_branch AND it.erp_product_id = p_producto AND venta_valida(s.estado)
     AND s.fecha BETWEEN (p_desde AT TIME ZONE 'America/El_Salvador')::date AND (p_hasta AT TIME ZONE 'America/El_Salvador')::date
     AND (s.fecha + s.hora) BETWEEN (p_desde AT TIME ZONE 'America/El_Salvador') AND (p_hasta AT TIME ZONE 'America/El_Salvador')
     AND lote_normal(it.lote) = lote_normal(p_lote)
  UNION ALL
  SELECT m.ocurrido_at, m.unidades, false
    FROM inv_movimientos m
    JOIN erp_sucursal_map e ON e.erp_sucursal_id = m.erp_sucursal_id AND e.branch_id = p_branch
    LEFT JOIN lotes l ON l.id = m.lote_id
   WHERE m.product_id = p_producto AND NOT m.vencidos
     AND m.tipo IN ('compra','traslado_salida','traslado_entrada','carga','descarga','vencido','devolucion_cliente','devolucion_proveedor')
     AND m.ocurrido_at BETWEEN p_desde AND p_hasta AND lote_normal(l.lote) = lote_normal(p_lote);
END $function$;
