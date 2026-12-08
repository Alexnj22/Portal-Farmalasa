-- 2x1 con precio propio, la caja suelta (2026-12-08). La versión anterior
-- (20261208…_promocion_2x1_con_precio_propio) cobraba la caja impar al precio
-- MÁS ALTO de la factura: con 3 cajas (par a $25 + una a $18.40) esperaba $50
-- y marcaba una venta bien hecha. La caja suelta va al precio más bajo cobrado.
-- Partido de la definición VIVA del 2026-12-08.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.promocion_control_hallazgos(p_desde date, p_hasta date, p_invoices bigint[] DEFAULT NULL::bigint[])
 RETURNS TABLE(regla_id bigint, invoice_id bigint, branch_id bigint, fecha date, motivo text, detalle jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH regla AS (
    SELECT r.* FROM public.promocion_reglas r
     WHERE r.activa AND r.inicio <= p_hasta AND r.fin >= p_desde
  ), pids AS (
    SELECT regla.product_id AS pid FROM regla
    UNION SELECT regla.requiere_product_id FROM regla WHERE regla.requiere_product_id IS NOT NULL
  ), lin AS (
    SELECT si.id AS invoice_id, si.branch_id, si.fecha, ii.erp_product_id AS pid, ii.cantidad,
           coalesce(nullif(ii.factor_unidades, 0), 1) AS f, ii.precio_unitario AS pu,
           ii.total_linea * CASE WHEN si.tipo_documento = 'CCF' THEN 1.13 ELSE 1 END AS bruto
      FROM public.sales_invoices si
      JOIN public.sales_invoice_items ii ON ii.invoice_id = si.id
     WHERE si.fecha BETWEEN p_desde AND p_hasta
       AND public.venta_valida(si.estado)
       AND (p_invoices IS NULL OR si.id = ANY (p_invoices))
       -- Una factura recién llegada puede traer el encabezado antes que todos
       -- sus renglones: el barrido sin facturas espera a que se asiente para no
       -- marcar un combo incompleto que en realidad estaba completo.
       AND (p_invoices IS NOT NULL OR si.created_at < now() - interval '3 minutes')
       AND ii.erp_product_id IN (SELECT pids.pid FROM pids)
  ), l AS (
    SELECT lin.*, CASE WHEN lin.pu > 0 THEN least(lin.cantidad, lin.bruto / lin.pu) ELSE 0 END AS pagadas FROM lin
  )
  -- combo
  SELECT r.id, i.invoice_id, i.branch_id, i.fecha,
         format('%s con precio de promoción lleva %s %s pagada%s de %s.',
                r.producto_texto, trim_scale(round(coalesce(p.pag, 0), 2)), r.requiere_texto,
                CASE WHEN round(coalesce(p.pag, 0), 2) = 1 THEN '' ELSE 's' END,
                trim_scale(i.u * r.por_unidad)),
         jsonb_build_object('unidades', i.u, 'pagadas_requeridas', coalesce(p.pag, 0),
                            'necesita', i.u * r.por_unidad)
    FROM regla r
    JOIN LATERAL (SELECT l.invoice_id, min(l.branch_id) AS branch_id, min(l.fecha) AS fecha, sum(l.cantidad * l.f) AS u
                    FROM l WHERE l.pid = r.product_id AND l.fecha BETWEEN r.inicio AND r.fin
                   GROUP BY l.invoice_id) i ON true
    LEFT JOIN LATERAL (SELECT sum(l.pagadas * l.f) AS pag FROM l
                        WHERE l.invoice_id = i.invoice_id AND l.pid = r.requiere_product_id) p ON true
   WHERE r.tipo = 'combo' AND coalesce(p.pag, 0) < i.u * r.por_unidad - 0.01
  UNION ALL
  -- regalo
  SELECT r.id, g.invoice_id, g.branch_id, g.fecha,
         format('Se regaló %s %s y la promoción alcanza para %s.',
                trim_scale(round(g.gratis, 2)), r.producto_texto,
                trim_scale(coalesce(q.u, 0) * r.por_unidad)),
         jsonb_build_object('gratis', g.gratis, 'alcanza', coalesce(q.u, 0) * r.por_unidad)
    FROM regla r
    JOIN LATERAL (SELECT l.invoice_id, min(l.branch_id) AS branch_id, min(l.fecha) AS fecha,
                         sum((l.cantidad - l.pagadas) * l.f) AS gratis
                    FROM l WHERE l.pid = r.product_id AND l.fecha BETWEEN r.inicio AND r.fin
                   GROUP BY l.invoice_id) g ON true
    LEFT JOIN LATERAL (SELECT sum(l.cantidad * l.f) AS u FROM l
                        WHERE l.invoice_id = g.invoice_id AND l.pid = r.requiere_product_id) q ON true
   WHERE r.tipo = 'regalo' AND g.gratis > coalesce(q.u, 0) * r.por_unidad + 0.01
  UNION ALL
  -- precio_2x1: por presentación (factor), contra la viñeta de esa presentación.
  -- Hay productos con dos presentaciones del mismo factor y viñetas distintas:
  -- manda la MÁS BAJA, para no marcar una venta bien hecha.
  -- Sólo la presentación MÁS GRANDE (la caja): la unidad suelta no tiene 2x1.
  SELECT r.id, t.invoice_id, t.branch_id, t.fecha,
         CASE WHEN r.precio IS NULL AND t.pu_min < v.vin - 0.02
              THEN format('%s se cobró a $%s; el precio normal es $%s.',
                          r.producto_texto, to_char(t.pu_min, 'FM999990.00'), to_char(v.vin, 'FM999990.00'))
              ELSE format('%s: se cobraron $%s por %s; con el 2x1 son $%s.',
                          r.producto_texto, to_char(t.cobrado, 'FM999990.00'), trim_scale(t.u),
                          to_char(e.esperado, 'FM999990.00'))
         END,
         jsonb_build_object('factor', t.f, 'unidades', t.u, 'cobrado', round(t.cobrado, 2),
                            'precio_cobrado', t.pu_min, 'vineta', v.vin, 'precio_promocion', r.precio)
    FROM regla r
    JOIN LATERAL (SELECT l.invoice_id, min(l.branch_id) AS branch_id, min(l.fecha) AS fecha, l.f,
                         sum(l.cantidad) AS u, sum(l.bruto) AS cobrado,
                         min(l.pu) FILTER (WHERE l.bruto > 0) AS pu_min
                    FROM l WHERE l.pid = r.product_id AND l.fecha BETWEEN r.inicio AND r.fin
                   GROUP BY l.invoice_id, l.f) t ON true
    JOIN LATERAL (SELECT min(pp.vineta) FILTER (WHERE pp.factor = t.f) AS vin,
                         max(pp.factor) AS fmax
                    FROM public.product_precios pp
                   WHERE pp.product_id = r.product_id AND pp.activo AND pp.vineta > 0) v
      ON v.vin IS NOT NULL AND t.f = v.fmax
    CROSS JOIN LATERAL (SELECT CASE WHEN r.precio IS NULL THEN ceil(t.u / 2) * v.vin
                                    ELSE floor(t.u / 2) * r.precio
                                         + mod(t.u, 2) * least(r.precio, coalesce(t.pu_min, 0))
                               END AS esperado) e
   WHERE r.tipo = 'precio_2x1'
     AND ((r.precio IS NULL AND t.pu_min < v.vin - 0.02)
          OR t.cobrado < e.esperado - 0.02);
END;
$function$;
