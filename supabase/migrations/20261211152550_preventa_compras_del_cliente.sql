SET lock_timeout = '5s';

-- Preventa · las compras del cliente por fechas (usuario, 2026-12-11: «en las
-- últimas compras, que salgan más; al abrir, que se pueda filtrar por fechas,
-- meses»). `preventa_cliente` trae sólo las 5 últimas para la ficha; esto las
-- trae por rango, con los productos de cada una, para el diálogo.
-- Mismo guardián y mismas exclusiones que `preventa_cliente`: el cliente de
-- mostrador y el genérico no tienen historial propio (sus facturas son de todo
-- el mundo). Tope de 60 compras por consulta; `hay_mas` avisa que hay más en
-- el rango. Usa `idx_sales_invoices_cliente_fecha`.
CREATE OR REPLACE FUNCTION public.preventa_compras_del_cliente(
  p_branch bigint, p_customer bigint, p_desde date, p_hasta date, p_limite int DEFAULT 60)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  c public.customers; v_lim int := least(greatest(coalesce(p_limite, 60), 1), 60);
  v_compras json; v_cuenta int; v_suma numeric;
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.customers WHERE id = p_customer;
  IF NOT FOUND OR public.es_cliente_mostrador(c.name, c.erp_id) OR public.cliente_es_generico(c.id) THEN
    RETURN json_build_object('compras', '[]'::json, 'cuenta', 0, 'suma', 0, 'hay_mas', false);
  END IF;
  SELECT count(*), coalesce(sum(si.total), 0) INTO v_cuenta, v_suma
    FROM public.sales_invoices si
   WHERE si.customer_id = c.id AND public.venta_valida(si.estado)
     AND si.fecha BETWEEN p_desde AND p_hasta;
  SELECT coalesce(json_agg(u ORDER BY u.fecha DESC, u.hora DESC NULLS LAST, u.id DESC), '[]'::json) INTO v_compras FROM (
    SELECT si.id, si.fecha, si.hora, si.total, si.tipo_documento, b.name AS sucursal,
           (SELECT coalesce(json_agg(json_build_object(
                     'producto_id', it.erp_product_id, 'nombre', coalesce(p.nombre, it.descripcion),
                     'cantidad', it.cantidad, 'presentacion', it.presentacion, 'factor', it.factor_unidades, 'total', it.total_linea,
                     'foto_url', p.foto_url, 'activo', coalesce(p.activo, true)) ORDER BY it.linea_num), '[]'::json)
              FROM public.sales_invoice_items it LEFT JOIN public.products p ON p.id = it.erp_product_id
             WHERE it.invoice_id = si.id) AS productos
      FROM public.sales_invoices si LEFT JOIN public.branches b ON b.id = si.branch_id
     WHERE si.customer_id = c.id AND public.venta_valida(si.estado)
       AND si.fecha BETWEEN p_desde AND p_hasta
     ORDER BY si.fecha DESC, si.hora DESC NULLS LAST, si.id DESC
     LIMIT v_lim) u;
  RETURN json_build_object('compras', v_compras, 'cuenta', v_cuenta, 'suma', round(v_suma, 2), 'hay_mas', v_cuenta > v_lim);
END $$;

REVOKE EXECUTE ON FUNCTION public.preventa_compras_del_cliente(bigint, bigint, date, date, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preventa_compras_del_cliente(bigint, bigint, date, date, int) TO authenticated, service_role;
