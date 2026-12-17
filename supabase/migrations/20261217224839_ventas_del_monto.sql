SET lock_timeout = '5s';

-- Las ventas válidas del día de una sucursal con un total exacto: las pistas
-- de una diferencia de corte (`ventasDelMonto`, revisión del 2026-12-17).
-- Lo hacía el navegador: traía 20 filas y DESPUÉS quitaba las anuladas con su
-- propio criterio. Así, el tope se aplicaba antes del filtro y la regla de
-- «qué cuenta como venta» vivía dos veces. Aquí decide `venta_valida`, antes
-- del tope. INVOKER: el RLS de `sales_invoices` sigue decidiendo qué sucursal
-- se ve.
CREATE OR REPLACE FUNCTION public.ventas_del_monto(p_branch bigint, p_dia date, p_monto numeric)
RETURNS json
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
  SELECT coalesce(json_agg(to_json(t)), '[]'::json)
    FROM (SELECT si.id, si.correlativo, si.total, si.tipo_pago, si.hora, si.estado
            FROM public.sales_invoices si
           WHERE si.fecha = p_dia AND si.branch_id = p_branch
             AND si.total = round(abs(p_monto), 2)
             AND public.venta_valida(si.estado)
           ORDER BY si.hora, si.id
           LIMIT 20) t;
$$;
REVOKE EXECUTE ON FUNCTION public.ventas_del_monto(bigint, date, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ventas_del_monto(bigint, date, numeric) TO authenticated, service_role;
