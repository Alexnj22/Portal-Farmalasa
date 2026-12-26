-- «Pago sin abonar» no avisa mientras se está corrigiendo ese abono (2026-12-26).
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.reservas_pagadas_sin_abono(p_dias integer DEFAULT 2)
 RETURNS TABLE(reserva_id bigint, sales_invoice_id bigint, branch_id bigint, codigo text, desde timestamptz)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
  SELECT r.id, si.id, r.branch_id, coalesce(r.pedido, 'R-' || lpad(r.id::text, 6, '0')), t.desde
    FROM public.app_reservas r
    LEFT JOIN public.preventas pv ON pv.id = r.preventa_id AND pv.estado = 'facturada'
    LEFT JOIN public.reserva_abonos_pendientes p ON p.reserva_id = r.id
    JOIN public.sales_invoices si ON si.id = coalesce(r.venta_amarrada_id, pv.sales_invoice_id)
    LEFT JOIN public.apartado_aplicaciones a ON a.reserva_id = r.id
    LEFT JOIN public.creditos_abonos_portal b ON b.id = a.abono_id
    CROSS JOIN LATERAL (SELECT coalesce(a.created_at, p.created_at, r.cerrada_at, pv.facturada_at) AS desde) t
   WHERE r.estado IN ('pendiente', 'lista', 'retirada')
     AND t.desde BETWEEN now() - make_interval(days => p_dias) AND now() - interval '30 minutes'
     AND si.tipo_pago = 'credito' AND public.venta_valida(si.estado)
     AND NOT coalesce(r.pago_prueba, false) AND r.saldo_favor IS NULL
     AND (p.id IS NOT NULL OR coalesce(r.anticipo, 0) > 0 OR (r.pago_metodo = 'en_linea' AND r.pago_estado = 'pagado'))
     AND (a.id IS NULL OR (a.modo = 'CREDITO' AND (b.id IS NULL OR b.anulado_at IS NOT NULL)))
     -- Una corrección en camino: el abono viejo ya no está y el nuevo todavía no entra.
     AND NOT EXISTS (SELECT 1 FROM public.creditos_abonos_por_reponer z
                      WHERE z.branch_id = si.branch_id AND z.credito_erp = a.credito_erp AND z.repuesto_at IS NULL AND z.cerrado_at IS NULL);
$function$;
