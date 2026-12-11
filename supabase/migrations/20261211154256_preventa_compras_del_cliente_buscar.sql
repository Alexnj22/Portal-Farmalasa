SET lock_timeout = '5s';

-- Preventa · «Sus compras» busca un producto (usuario, 2026-12-11: «no hay
-- buscador para saber cuándo compró un producto»). Agrega `p_buscar`: con
-- texto, sólo las compras que tienen un producto que coincide, con la regla
-- única de búsqueda (`busqueda_palabras` + `busqueda_coincide`), y cada
-- producto lleva `coincide` para resaltarlo. Sin texto, lo mismo de antes.
-- Se quita la firma vieja: si no, quedan dos sobrecargas con sus permisos.
DROP FUNCTION IF EXISTS public.preventa_compras_del_cliente(bigint, bigint, date, date, int);

CREATE FUNCTION public.preventa_compras_del_cliente(
  p_branch bigint, p_customer bigint, p_desde date, p_hasta date, p_buscar text DEFAULT NULL, p_limite int DEFAULT 60)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  c public.customers; v_lim int := least(greatest(coalesce(p_limite, 60), 1), 60);
  v_pal jsonb := CASE WHEN length(btrim(coalesce(p_buscar, ''))) >= 2 THEN public.busqueda_palabras(p_buscar) END;
  v_compras json; v_cuenta int; v_suma numeric;
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.customers WHERE id = p_customer;
  IF NOT FOUND OR public.es_cliente_mostrador(c.name, c.erp_id) OR public.cliente_es_generico(c.id) THEN
    RETURN json_build_object('compras', '[]'::json, 'cuenta', 0, 'suma', 0, 'hay_mas', false);
  END IF;
  WITH m AS (
    SELECT si.id, si.fecha, si.hora, si.total, si.tipo_documento, si.branch_id
      FROM public.sales_invoices si
     WHERE si.customer_id = c.id AND public.venta_valida(si.estado)
       AND si.fecha BETWEEN p_desde AND p_hasta
       AND (v_pal IS NULL OR EXISTS (
             SELECT 1 FROM public.sales_invoice_items it LEFT JOIN public.products p ON p.id = it.erp_product_id
              WHERE it.invoice_id = si.id AND public.busqueda_coincide(v_pal, coalesce(p.nombre, it.descripcion))))
  )
  SELECT (SELECT count(*) FROM m), (SELECT coalesce(sum(total), 0) FROM m),
         (SELECT coalesce(json_agg(u ORDER BY u.fecha DESC, u.hora DESC NULLS LAST, u.id DESC), '[]'::json) FROM (
            SELECT m.id, m.fecha, m.hora, m.total, m.tipo_documento, b.name AS sucursal,
                   (SELECT coalesce(json_agg(json_build_object(
                             'producto_id', it.erp_product_id, 'nombre', coalesce(p.nombre, it.descripcion),
                             'cantidad', it.cantidad, 'presentacion', it.presentacion, 'factor', it.factor_unidades, 'total', it.total_linea,
                             'foto_url', p.foto_url, 'activo', coalesce(p.activo, true),
                             'coincide', v_pal IS NOT NULL AND public.busqueda_coincide(v_pal, coalesce(p.nombre, it.descripcion))) ORDER BY it.linea_num), '[]'::json)
                      FROM public.sales_invoice_items it LEFT JOIN public.products p ON p.id = it.erp_product_id
                     WHERE it.invoice_id = m.id) AS productos
              FROM m LEFT JOIN public.branches b ON b.id = m.branch_id
             ORDER BY m.fecha DESC, m.hora DESC NULLS LAST, m.id DESC
             LIMIT v_lim) u)
    INTO v_cuenta, v_suma, v_compras;
  RETURN json_build_object('compras', v_compras, 'cuenta', v_cuenta, 'suma', round(v_suma, 2), 'hay_mas', v_cuenta > v_lim);
END $$;

REVOKE EXECUTE ON FUNCTION public.preventa_compras_del_cliente(bigint, bigint, date, date, text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preventa_compras_del_cliente(bigint, bigint, date, date, text, int) TO authenticated, service_role;
