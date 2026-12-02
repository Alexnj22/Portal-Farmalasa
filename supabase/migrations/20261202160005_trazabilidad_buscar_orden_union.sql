SET lock_timeout = '5s';

-- Los nombres de columna de un UNION salen de la PRIMERA rama: con los
-- erróneos primero, `t.fecha` no existía. Las compras van primero.
CREATE OR REPLACE FUNCTION public.trazabilidad_buscar(p_q text)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_res json;
  v_palabras jsonb;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('trazabilidad', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes acceso a trazabilidad' USING ERRCODE = '42501';
  END IF;
  IF length(trim(coalesce(p_q, ''))) < 2 THEN
    RETURN '[]'::json;
  END IF;
  v_palabras := public.busqueda_palabras(p_q);

  WITH prod AS (
    SELECT b.id, b.puntaje
      FROM public.busqueda_productos(p_q, false, false, false, true) b
     WHERE b.id <> 5307
     ORDER BY b.puntaje DESC
     LIMIT 15
  ), compras AS (
    SELECT 'compra'::text AS tipo, i.id::bigint AS ref_id, i.erp_product_id AS product_id,
           p.nombre, i.lote, i.fecha_vencimiento AS vence, i.cantidad,
           r.fecha, r.branch_id, br.name AS sucursal, r.proveedor, NULL::text AS estado,
           NULL::text AS renglon_factura, pr.puntaje
      FROM prod pr
      JOIN public.purchase_receipt_items i ON i.erp_product_id = pr.id
      JOIN public.purchase_receipts r ON r.id = i.receipt_id
      JOIN public.products p ON p.id = i.erp_product_id
      LEFT JOIN public.branches br ON br.id = r.branch_id
     ORDER BY r.fecha DESC
     LIMIT 80
  ), erroneos AS (
    SELECT 'erroneo'::text, e.id, e.product_id,
           'PRODUCTO ERRÓNEO DE PROVEEDOR', e.numero_lote, NULL::date, e.unidades,
           coalesce(r.fecha, e.created_at::date), r.branch_id, br.name, e.emisor_nombre, e.estado,
           e.descripcion, 1000::numeric
      FROM public.compra_renglon_erroneo e
      LEFT JOIN LATERAL (
        SELECT pr2.fecha, pr2.branch_id FROM public.purchase_receipts pr2
         WHERE pr2.erp_purchase_id = e.erp_compra_id ORDER BY pr2.id DESC LIMIT 1
      ) r ON e.erp_compra_id IS NOT NULL
      LEFT JOIN public.branches br ON br.id = r.branch_id
     WHERE e.deshecho_at IS NULL
       AND public.busqueda_coincide(v_palabras, e.descripcion)
     ORDER BY e.created_at DESC
     LIMIT 40
  )
  SELECT coalesce(json_agg(to_json(t) ORDER BY t.fecha DESC, t.ref_id DESC), '[]'::json)
    INTO v_res
    FROM (SELECT * FROM compras UNION ALL SELECT * FROM erroneos) t;
  RETURN v_res;
END;
$$;

