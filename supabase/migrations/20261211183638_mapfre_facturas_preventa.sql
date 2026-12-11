-- Caja · copago de Mapfre automático (2026-12-11): la lista de facturas dice
-- de qué preventa salió cada una (`preventa_id`), para que el cobro desde el
-- portal anote el ingreso del asegurado sobre SU factura, sin adivinarla.
-- Partido de la definición viva (20261211181821).
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.mapfre_facturas(p_branch_id integer, p_buscar text DEFAULT NULL::text, p_dias integer DEFAULT 60)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_hoy    date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  -- Desde que el cobro existe (2026-10-19, decisión del usuario: «que tome en
  -- cuenta desde ahora»). Lo anterior se anotó como «Otro» y no se reabre.
  v_desde  date := greatest(v_hoy - greatest(least(coalesce(p_dias, 60), 120), 0), DATE '2026-10-19');
  v_buscar text := nullif(upper(btrim(coalesce(p_buscar, ''))), '');
  v_mapfre bigint := public.mapfre_customer_id();
  v_out    json;
BEGIN
  IF NOT (SELECT auth_has_module_permission('caja_vales', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF coalesce((SELECT auth_module_scope('caja_vales')), '') <> 'ALL'
     AND p_branch_id IS DISTINCT FROM (SELECT auth_employee_branch_id()) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF v_mapfre IS NULL THEN RETURN '[]'::json; END IF;

  WITH f AS (
    SELECT si.id, si.fecha, si.hora, si.correlativo, si.total,
           -- La gestión de Mapfre viaja en la nota de la preventa que hizo la
           -- venta (2026-12-11): «Mapfre <gestión> · <asegurado>».
           pv.id AS preventa_id,
           pv.venta->>'nota' AS nota,
           -- El asegurado que eligió quien vendió (con el copago, 2026-12-11).
           pv.venta->'asegurado' AS asegurado_preventa,
           substring(pv.venta->>'nota' FROM '(?i)mapfre\s+([^\s·]+)') AS gestion
      FROM public.sales_invoices si
      LEFT JOIN LATERAL (SELECT p.id, p.venta FROM public.preventas p
                          WHERE p.branch_id = si.branch_id AND p.externo_id = si.erp_invoice_id::text
                          ORDER BY p.id DESC LIMIT 1) pv ON true
     WHERE si.branch_id = p_branch_id AND si.customer_id = v_mapfre
       AND si.fecha >= v_desde AND public.venta_valida(si.estado)
  ), d AS (
    SELECT f.*,
           (SELECT round(sum(i.total_linea), 2) FROM public.sales_invoice_items i
             WHERE i.invoice_id = f.id AND i.erp_product_id = 0) AS asegurado,
           (SELECT json_agg(json_build_object('descripcion', i.descripcion, 'cantidad', i.cantidad) ORDER BY i.linea_num)
              FROM public.sales_invoice_items i
             WHERE i.invoice_id = f.id AND i.erp_product_id <> 0) AS productos
      FROM f
  ), c AS (
    SELECT d.*,
           coalesce(
             (SELECT json_build_object('movimiento', m.id, 'monto', m.monto, 'forma_pago', m.forma_pago,
                                       'autorizacion', m.autorizacion, 'registrado_at', m.registrado_at,
                                       'asegurado', cu.name)
                FROM public.caja_movimientos_portal m
                LEFT JOIN public.customers cu ON cu.id = m.customer_id
               WHERE m.invoice_id = d.id AND m.tipo_codigo = 'MAPFRE' AND m.anulado_at IS NULL
               LIMIT 1),
             -- Cobrada sin anotar y explicada en el corte de ese día (2026-11-07).
             (SELECT json_build_object('diferencia', df.id, 'corte', df.corte_id, 'monto', d.asegurado,
                                       'forma_pago', 'EFECTIVO', 'autorizacion', NULL,
                                       'registrado_at', df.registrado_at, 'asegurado', NULL)
                FROM public.cortes_caja_diferencias df
               WHERE df.mapfre_invoice_id = d.id AND df.anulada_at IS NULL
               LIMIT 1)) AS cobro,
           (SELECT json_build_object('movimiento', m.id, 'concepto', m.concepto, 'registrado_at', m.registrado_at)
              FROM public.caja_movimientos_portal m
             WHERE m.branch_id = p_branch_id AND m.fecha = d.fecha AND m.tipo = 'ENTRADA'
               AND m.anulado_at IS NULL AND coalesce(m.tipo_codigo, 'OTRO_ENTRADA') = 'OTRO_ENTRADA'
               AND abs(m.monto - d.asegurado) < 0.01
             ORDER BY m.id LIMIT 1) AS como_otro
      FROM d
     WHERE d.asegurado > 0
  )
  SELECT coalesce(json_agg(json_build_object(
           'id', c.id, 'fecha', c.fecha, 'hora', c.hora, 'correlativo', c.correlativo,
           'total_mapfre', c.total, 'asegurado', c.asegurado, 'productos', c.productos,
           'gestion', c.gestion, 'nota', c.nota, 'asegurado_preventa', c.asegurado_preventa, 'preventa_id', c.preventa_id,
           'cobro', c.cobro, 'como_otro', CASE WHEN c.cobro IS NULL THEN c.como_otro END,
           'estado', CASE WHEN c.cobro IS NOT NULL THEN 'COBRADA'
                          WHEN c.como_otro IS NOT NULL THEN 'ANOTADA_COMO_OTRO'
                          ELSE 'POR_COBRAR' END)
         ORDER BY (c.cobro IS NULL AND c.como_otro IS NULL) DESC, c.fecha DESC, c.hora DESC), '[]'::json)
    INTO v_out
    FROM c
   WHERE v_buscar IS NULL
      OR c.correlativo ILIKE '%' || v_buscar || '%'
      OR upper(coalesce(c.nota, '')) LIKE '%' || v_buscar || '%'
      OR EXISTS (SELECT 1 FROM json_array_elements(coalesce(c.productos, '[]'::json)) p
                  WHERE upper(p ->> 'descripcion') LIKE '%' || v_buscar || '%');
  RETURN v_out;
END $function$;
