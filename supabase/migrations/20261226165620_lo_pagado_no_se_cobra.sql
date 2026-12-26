-- Lo que el cliente ya pagó y todavía no entra a su crédito (2026-12-26).
-- Entre la factura y el abono pasan unos minutos; en ese rato no se le muestra
-- como deuda ni se le vuelve a cobrar. Lo leen app-clientes, creditos-erp y los avisos.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.creditos_pagado_sin_abonar(p_customer bigint DEFAULT NULL, p_branch bigint DEFAULT NULL, p_creditos text[] DEFAULT NULL)
 RETURNS TABLE(id bigint, branch_id bigint, credito_erp text, pagado numeric)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions' SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  RETURN QUERY
  WITH c AS MATERIALIZED (
    SELECT x.id, x.branch_id, x.credito_erp, x.factura_erp, x.saldo, x.abonado
      FROM public.creditos_de_clientes x
     WHERE x.saldo > 0.004
       AND (p_customer IS NULL OR x.customer_id = p_customer)
       AND (p_branch IS NULL OR x.branch_id = p_branch)
       AND (p_creditos IS NULL OR x.credito_erp = ANY (p_creditos))
  ), p AS (
    -- La preventa ya es factura y sus reservas siguen abiertas.
    SELECT c.id, r.id AS reserva, k.pagado AS monto
      FROM c
      JOIN public.preventas pv ON pv.externo_id = c.factura_erp AND pv.branch_id = c.branch_id AND pv.sistema = 'caja' AND pv.estado IN ('viva', 'facturada')
      JOIN public.app_reservas r ON r.preventa_id = pv.id AND r.id = ANY (pv.reservas_ids)
      CROSS JOIN LATERAL public.reserva_cuenta(r.id) k
     WHERE r.estado IN ('pendiente', 'lista') AND NOT coalesce(r.pago_prueba, false) AND k.pagado > 0.004
       AND NOT EXISTS (SELECT 1 FROM public.apartado_aplicaciones a WHERE a.reserva_id = r.id)
    UNION
    -- Se cerraron amarrándolas a su venta y esperan el abono.
    SELECT c.id, z.reserva_id, z.monto
      FROM c
      JOIN public.sales_invoices si ON si.erp_invoice_id = c.factura_erp AND si.branch_id = c.branch_id
      JOIN public.reserva_abonos_pendientes z ON z.sales_invoice_id = si.id
     WHERE NOT EXISTS (SELECT 1 FROM public.apartado_aplicaciones a WHERE a.reserva_id = z.reserva_id)
    UNION
    -- Se mandaron a la caja y falta anotar el abono.
    SELECT c.id, a.reserva_id, a.monto
      FROM c
      JOIN public.apartado_aplicaciones a ON a.branch_id = c.branch_id AND a.credito_erp = c.credito_erp
     WHERE a.reserva_id IS NOT NULL AND a.modo = 'CREDITO' AND a.abono_id IS NULL
  ), t AS (SELECT p.id, sum(p.monto) AS monto FROM p GROUP BY p.id)
  -- Un abono que la caja ya tiene y el portal todavía no anotó ya bajó el saldo: no se descuenta dos veces.
  SELECT c.id, c.branch_id::bigint, c.credito_erp, v.pagado
    FROM t JOIN c ON c.id = t.id
    CROSS JOIN LATERAL (SELECT round(least(c.saldo, t.monto - greatest(0, c.abonado - coalesce((
        SELECT sum(b.monto) FROM public.creditos_abonos_portal b
         WHERE b.branch_id = c.branch_id AND b.credito_erp = c.credito_erp AND b.anulado_at IS NULL), 0))), 2) AS pagado) v
   WHERE v.pagado > 0.004;
END;
$function$;
REVOKE ALL ON FUNCTION public.creditos_pagado_sin_abonar(bigint, bigint, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.creditos_pagado_sin_abonar(bigint, bigint, text[]) TO service_role;

-- Un crédito cubierto por lo ya pagado no está vencido: no se avisa a nadie.
CREATE OR REPLACE FUNCTION public.creditos_pasados_del_plazo(p_dias integer DEFAULT 30)
 RETURNS TABLE(id bigint, branch_id bigint, sala text, credito_erp text, cliente text, saldo numeric, fecha date, dias integer, customer_id bigint, vendedor_id uuid, vendedor text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
    RETURN QUERY
    SELECT c.id, c.branch_id, b.name, c.credito_erp, c.cliente, c.saldo - coalesce(y.pagado, 0), c.fecha,
           (current_date - c.fecha)::integer,
           c.customer_id, c.vendedor_id, e.name
    FROM public.creditos_de_clientes c
    JOIN public.branches  b ON b.id = c.branch_id
    LEFT JOIN public.employees e ON e.id = c.vendedor_id
    LEFT JOIN public.creditos_pagado_sin_abonar() y ON y.id = c.id
    WHERE c.saldo - coalesce(y.pagado, 0) > 0.004
      AND current_date - c.fecha > p_dias
    ORDER BY c.fecha;
END;
$function$;
