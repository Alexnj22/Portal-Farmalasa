SET lock_timeout = '5s';
-- Ola de la venta, pedido de Diseño aprobado por el usuario (2026-12-12): el
-- panel «Para ofrecer» de la venta.
--   corto_vence  → lotes de la sucursal que vencen pronto (la MISMA ventana del
--                  «Vence pronto: véndelo primero» del Hoy del mostrador).
--   a_desplazar  → existencia (en unidades) por encima del MÁX de la sucursal
--                  (un MÁX en 0 o sin MÁX no cuenta), o sin ventas en N días
--                  con existencia; `dias_sin_venta` null = más de N días.
-- Medido (2026-12-12): buscar la última venta en un año costaba 311 ms y 21 mil
-- bloques sólo esa parte; con la ventana de N días la función entera mide
-- 61 ms (sucursal 2) y 74 ms (sucursal 4) en caché. Pedirla al abrir la venta,
-- no en cada cambio.
-- Los criterios no los confirmó el usuario: viven como constantes arriba de la
-- función para moverlos fácil.

-- La ventana de «vence pronto», en UN sitio: hasta el último día del mes de
-- hoy + 6. La leen para_vender_en_la_sala y preventa_para_ofrecer.
CREATE OR REPLACE FUNCTION public.vence_pronto_corte(p_hoy date)
 RETURNS date LANGUAGE sql IMMUTABLE
 SET search_path = public, extensions AS $f$
  SELECT (date_trunc('month', p_hoy) + interval '7 months')::date;
$f$;
REVOKE EXECUTE ON FUNCTION public.vence_pronto_corte(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vence_pronto_corte(date) TO authenticated, service_role;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.para_vender_en_la_sala(bigint)'::regprocedure);
  v_viejo text := $q$v_corte := (date_trunc('month', v_hoy) + interval '7 months')::date;$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_viejo, ''))) / length(v_viejo) <> 1 THEN
    RAISE EXCEPTION 'para_vender_en_la_sala no tiene el trozo esperado, no se toca';
  END IF;
  EXECUTE replace(v_def, v_viejo, $q$v_corte := public.vence_pronto_corte(v_hoy);$q$);
END $$;

CREATE OR REPLACE FUNCTION public.preventa_para_ofrecer(p_branch bigint)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $function$
DECLARE
  -- Criterios (propuestos, sin confirmar por el usuario): moverlos aquí.
  c_tope            CONSTANT int := 24;   -- filas por lista
  c_dias_sin_venta  CONSTANT int := 60;   -- «sin ventas en N días»
  v_hoy  date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_suc  int;
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT m.erp_sucursal_id INTO v_suc FROM public.erp_sucursal_map m WHERE m.branch_id = p_branch AND NOT m.es_bodega LIMIT 1;
  IF v_suc IS NULL THEN RETURN json_build_object('corto_vence', '[]'::json, 'a_desplazar', '[]'::json); END IF;

  RETURN (
  -- En UNIDADES: una fila puede ser «CAJA 1x100» (misma cuenta que
  -- app_existencias_netas y la bodega de preventa_cotizar).
  WITH inv AS MATERIALIZED (
    SELECT i.erp_product_id AS id, i.lote, i.fecha_vencimiento,
           i.cantidad * coalesce(f.factor, nullif(substring(lower(coalesce(i.detalle, '')) FROM 'x\s*(\d+)'), '')::int, 1) AS unidades
      FROM public.inventory i
      LEFT JOIN public.v_product_factor f
        ON f.product_id = i.erp_product_id AND f.pres_key = upper(btrim(coalesce(i.presentacion, '')))
     WHERE i.erp_sucursal_id = v_suc AND NOT i.is_vencidos AND i.cantidad > 0
  ),
  exist AS MATERIALIZED (
    SELECT id, sum(unidades) AS existencia FROM inv GROUP BY 1
  ),
  -- Sólo se mira la ventana: lo que no vendió en ella es «más de N días» (null).
  ultima AS MATERIALIZED (
    SELECT it.erp_product_id AS id, max(s.fecha) AS fecha
      FROM public.sales_invoices s
      JOIN public.sales_invoice_items it ON it.invoice_id = s.id
     WHERE s.branch_id = p_branch AND s.fecha >= v_hoy - c_dias_sin_venta AND public.venta_valida(s.estado)
     GROUP BY 1
  ),
  desplazar AS (
    SELECT e.id, e.existencia, mx.maximo,
           CASE WHEN u.fecha IS NULL THEN NULL ELSE v_hoy - u.fecha END AS dias_sin_venta,
           CASE WHEN mx.maximo > 0 AND e.existencia > mx.maximo THEN e.existencia - mx.maximo ELSE 0 END AS exceso
      FROM exist e
      LEFT JOIN public.product_stock_params ps ON ps.erp_sucursal_id = v_suc AND ps.erp_product_id = e.id
      LEFT JOIN LATERAL (SELECT public.minmax_eff_max(ps.min_units, ps.max_units, ps.manual_min, ps.manual_max) AS maximo) mx ON true
      LEFT JOIN ultima u ON u.id = e.id
     WHERE (mx.maximo > 0 AND e.existencia > mx.maximo) OR u.fecha IS NULL
  )
  SELECT json_build_object(
    'corto_vence', (SELECT coalesce(json_agg(t ORDER BY t.vence, t.nombre), '[]'::json) FROM (
        SELECT i.id AS product_id, p.nombre, p.foto_url AS foto, sum(i.unidades) AS existencia,
               i.fecha_vencimiento AS vence, i.lote
          FROM inv i
          JOIN public.products p ON p.id = i.id AND p.activo IS DISTINCT FROM false AND NOT coalesce(p.oculto_en_ventas, false)
         WHERE i.fecha_vencimiento >= v_hoy AND i.fecha_vencimiento < public.vence_pronto_corte(v_hoy)
         GROUP BY i.id, p.nombre, p.foto_url, i.fecha_vencimiento, i.lote
         ORDER BY i.fecha_vencimiento, p.nombre
         LIMIT c_tope) t),
    'a_desplazar', (SELECT coalesce(json_agg(t ORDER BY t.exceso DESC, t.dias_sin_venta DESC NULLS FIRST, t.nombre), '[]'::json) FROM (
        SELECT d.id AS product_id, p.nombre, p.foto_url AS foto, d.existencia, nullif(d.maximo, 0) AS maximo,
               d.dias_sin_venta, d.exceso
          FROM desplazar d
          JOIN public.products p ON p.id = d.id AND p.activo IS DISTINCT FROM false AND NOT coalesce(p.oculto_en_ventas, false)
         ORDER BY d.exceso DESC, d.dias_sin_venta DESC NULLS FIRST, p.nombre
         LIMIT c_tope) t)
  ));
END $function$;
REVOKE EXECUTE ON FUNCTION public.preventa_para_ofrecer(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preventa_para_ofrecer(bigint) TO authenticated, service_role;
