-- Seguimiento de clientes por sucursal (2026-12-09): dos listas para llamar.
--   · recompras: quien compra el mismo producto en 3+ meses distintos de los
--     últimos 6, con la fecha en que le toca volver (última + intervalo medio).
--   · perdidos: quien compró 3+ veces entre hace 8 y hace 3 meses y no volvió
--     a la sucursal en los últimos 3 (y si ahora compra en otra nuestra).
-- Quién la ve: `clientes` (ver) y el alcance de ventas (`alcance_de_ventas`):
-- con alcance de una sala, sólo la propia. Los montos sólo con
-- `clientes_ver_montos`. Los clientes genéricos (más de 300 compras en 6
-- meses) y las fichas anonimizadas o deshabilitadas no salen.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.clientes_seguimiento(p_lista text, p_branch bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_puede boolean;
  v_sala  integer;
  v_branch bigint;
  v_montos boolean;
  v_salas json;
  v_filas json;
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN
  IF p_lista NOT IN ('recompras', 'perdidos') THEN
    RAISE EXCEPTION 'Lista desconocida' USING ERRCODE = '22023';
  END IF;
  IF NOT coalesce((SELECT public.auth_has_module_permission('clientes', 'can_view')), false) THEN
    RAISE EXCEPTION 'Tu cargo no puede ver los clientes' USING ERRCODE = '42501';
  END IF;
  SELECT a.puede, a.sala INTO v_puede, v_sala FROM public.alcance_de_ventas() a;
  IF NOT coalesce(v_puede, false) THEN
    RAISE EXCEPTION 'Tu cargo no puede ver las ventas de la sucursal' USING ERRCODE = '42501';
  END IF;
  v_montos := coalesce((SELECT public.auth_has_module_permission('clientes_ver_montos', 'can_view')), false);

  -- Las sucursales que puede elegir: las que vendieron en los últimos 90 días.
  SELECT coalesce(json_agg(json_build_object('id', b.id, 'name', b.name) ORDER BY b.name), '[]'::json)
    INTO v_salas
    FROM public.branches b
   WHERE (v_sala IS NULL OR b.id = v_sala)
     AND EXISTS (SELECT 1 FROM public.sales_invoices s
                  WHERE s.branch_id = b.id AND s.fecha >= v_hoy - 90);

  v_branch := coalesce(p_branch, v_sala, (SELECT public.auth_employee_branch_id()));
  IF v_sala IS NOT NULL AND v_branch IS DISTINCT FROM v_sala THEN
    RAISE EXCEPTION 'Sólo puedes ver tu sucursal' USING ERRCODE = '42501';
  END IF;
  IF v_branch IS NULL THEN
    RETURN json_build_object('sala', NULL, 'salas', v_salas, 'montos', v_montos, 'filas', '[]'::json);
  END IF;

  IF p_lista = 'recompras' THEN
    WITH lin AS MATERIALIZED (
      SELECT si.customer_id, si.fecha, ii.erp_product_id, ii.descripcion, ii.total_linea
        FROM public.sales_invoices si
        JOIN public.sales_invoice_items ii ON ii.invoice_id = si.id
       WHERE si.branch_id = v_branch AND si.fecha >= v_hoy - 180
         AND public.venta_valida(si.estado)
         AND si.customer_id IS NOT NULL
         AND coalesce(ii.erp_product_id, 0) <> 0
         AND ii.descripcion NOT ILIKE 'RECARGA%'
    ),
    par AS (
      SELECT customer_id, erp_product_id, max(descripcion) AS nombre,
             count(DISTINCT fecha) AS compras,
             min(fecha) AS primera, max(fecha) AS ultima,
             sum(total_linea) AS monto
        FROM lin GROUP BY 1, 2
      HAVING count(DISTINCT date_trunc('month', fecha)) >= 3
    ),
    par2 AS (
      SELECT p.*, greatest(1, round((p.ultima - p.primera)::numeric / (p.compras - 1)))::int AS intervalo
        FROM par p
    ),
    cli AS (
      SELECT p.customer_id,
             min(p.ultima + p.intervalo) AS proxima,
             max(p.ultima) AS ultima,
             sum(p.monto) / 6 AS monto_mes,
             json_agg(json_build_object(
               'erp_product_id', p.erp_product_id, 'nombre', p.nombre, 'compras', p.compras,
               'intervalo_dias', p.intervalo, 'ultima', p.ultima, 'proxima', p.ultima + p.intervalo)
               ORDER BY p.ultima + p.intervalo) AS productos
        FROM par2 p GROUP BY 1
    ),
    t AS (
      SELECT c.id AS customer_id, c.name AS nombre,
             nullif(btrim(coalesce(c.phone, c.telefono2, '')), '') AS telefono,
             coalesce(c.acepta_promociones, false) AS acepta_mensajes,
             x.proxima, x.ultima,
             CASE WHEN x.proxima < v_hoy THEN 'toca'
                  WHEN x.proxima <= v_hoy + 7 THEN 'semana'
                  ELSE 'despues' END AS cuando,
             CASE WHEN v_montos THEN round(x.monto_mes, 2) END AS monto_mes,
             x.productos
        FROM cli x
        JOIN public.customers c ON c.id = x.customer_id
       WHERE c.anonimizada_at IS NULL AND c.deshabilitada_at IS NULL
         AND (SELECT count(*) FROM (SELECT 1 FROM public.sales_invoices g
                WHERE g.customer_id = c.id AND g.fecha >= v_hoy - 180 LIMIT 301) z) <= 300
    )
    SELECT coalesce(json_agg(to_json(t) ORDER BY t.proxima, t.nombre), '[]'::json) INTO v_filas FROM t;
  ELSE
    WITH antes AS MATERIALIZED (
      SELECT si.customer_id, count(*) AS compras, sum(si.total) AS monto, max(si.fecha) AS ultima
        FROM public.sales_invoices si
       WHERE si.branch_id = v_branch
         AND si.fecha BETWEEN v_hoy - 240 AND v_hoy - 91
         AND public.venta_valida(si.estado)
         AND si.customer_id IS NOT NULL
       GROUP BY 1 HAVING count(*) >= 3
    ),
    perd AS (
      SELECT a.* FROM antes a
       WHERE NOT EXISTS (SELECT 1 FROM public.sales_invoices s
                          WHERE s.customer_id = a.customer_id AND s.branch_id = v_branch
                            AND s.fecha > v_hoy - 91 AND public.venta_valida(s.estado))
    ),
    t AS (
      SELECT c.id AS customer_id, c.name AS nombre,
             nullif(btrim(coalesce(c.phone, c.telefono2, '')), '') AS telefono,
             coalesce(c.acepta_promociones, false) AS acepta_mensajes,
             p.compras, p.ultima,
             CASE WHEN v_montos THEN round(p.monto / 5, 2) END AS monto_mes,
             (SELECT coalesce(json_agg(json_build_object('nombre', q.nombre, 'veces', q.veces) ORDER BY q.veces DESC, q.nombre), '[]'::json)
                FROM (SELECT max(ii.descripcion) AS nombre, count(*) AS veces
                        FROM public.sales_invoices s
                        JOIN public.sales_invoice_items ii ON ii.invoice_id = s.id
                       WHERE s.customer_id = c.id AND s.branch_id = v_branch
                         AND s.fecha BETWEEN v_hoy - 240 AND v_hoy - 91
                         AND public.venta_valida(s.estado)
                         AND coalesce(ii.erp_product_id, 0) <> 0
                         AND ii.descripcion NOT ILIKE 'RECARGA%'
                       GROUP BY ii.erp_product_id ORDER BY count(*) DESC LIMIT 3) q) AS productos,
             (SELECT json_agg(DISTINCT b.name)
                FROM public.sales_invoices s JOIN public.branches b ON b.id = s.branch_id
               WHERE s.customer_id = c.id AND s.branch_id <> v_branch
                 AND s.fecha > v_hoy - 91 AND public.venta_valida(s.estado)) AS ahora_en
        FROM perd p
        JOIN public.customers c ON c.id = p.customer_id
       WHERE c.anonimizada_at IS NULL AND c.deshabilitada_at IS NULL
         AND (SELECT count(*) FROM (SELECT 1 FROM public.sales_invoices g
                WHERE g.customer_id = c.id AND g.fecha >= v_hoy - 180 LIMIT 301) z) <= 300
    )
    SELECT coalesce(json_agg(to_json(t) ORDER BY t.monto_mes DESC NULLS LAST, t.compras DESC, t.nombre), '[]'::json)
      INTO v_filas FROM t;
  END IF;

  RETURN json_build_object('sala', v_branch, 'salas', v_salas, 'montos', v_montos,
                           'hoy', v_hoy, 'filas', v_filas);
END;
$function$;

ALTER FUNCTION public.clientes_seguimiento(text, bigint) SET plan_cache_mode = 'force_custom_plan';
REVOKE EXECUTE ON FUNCTION public.clientes_seguimiento(text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clientes_seguimiento(text, bigint) TO authenticated, service_role;
