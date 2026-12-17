SET lock_timeout = '5s';

-- Una preventa cobrada desde el portal sale de «En caja» en todas las
-- computadoras al momento (2026-12-17). Hasta ahora sólo salía en la que la
-- cobró; en las demás seguía hasta que `preventas_cerrar_facturadas` la pasaba a
-- facturada (hasta 3 minutos). El estado NO se adelanta: ese cierre sólo toma
-- las «viva», y es el que la liga a su factura, cierra sus reservas y avisa si
-- se cobró distinto. La cola de la caja la excluye; la lista de la sucursal
-- trae `cobrada_at` para que la pantalla no la cuente en caja.
-- Desde las definiciones vivas.
CREATE OR REPLACE FUNCTION public.kiosco_caja_cola(p_device_id uuid, p_device_token uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_branch bigint := public.kiosco_sucursal(p_device_id, p_device_token);
BEGIN
  IF v_branch IS NULL THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_INVALID';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.kiosk_devices WHERE id = p_device_id AND tipo = 'caja') THEN
    RAISE EXCEPTION 'KIOSK_NO_ES_CAJA';
  END IF;

  UPDATE public.kiosk_devices SET last_active_at = now()
   WHERE id = p_device_id AND (last_active_at IS NULL OR last_active_at < now() - interval '1 minute');

  RETURN (
    SELECT coalesce(json_agg(to_json(t) ORDER BY t.enviada_at), '[]'::json)
      FROM (
        SELECT p.id,
               p.externo_ref                     AS referencia,
               p.venta->>'codigo'                AS codigo,
               p.estado,
               p.origen,
               p.total,
               p.enviada_at,
               p.venta->>'documento'             AS documento,
               p.venta->>'pago'                  AS pago,
               coalesce((p.venta->>'puntos')::int, 0) AS puntos,
               CASE WHEN coalesce((p.venta->'cliente'->>'generico')::boolean, false) OR c.id IS NULL
                    THEN NULL ELSE c.name END    AS cliente,
               e.id                              AS vendedor_id,
               e.name                            AS vendedor,
               (SELECT coalesce(json_agg(json_build_object(
                         'nombre', r->>'nombre',
                         'cantidad', (r->>'cantidad')::numeric,
                         'subtotal', (r->>'subtotal')::numeric)), '[]'::json)
                  FROM jsonb_array_elements(coalesce(p.venta->'renglones', '[]'::jsonb)) r) AS renglones
          FROM public.preventas p
          LEFT JOIN public.customers c ON c.id = p.customer_id
          LEFT JOIN public.employees e ON e.id = p.enviada_por
         WHERE p.branch_id = v_branch
           AND p.sistema = 'caja'
           AND p.estado IN ('viva', 'sin_enlace', 'enviando')
           -- Ya cobrada desde el portal: sale de la cola en todas las cajas, sin
           -- esperar a que el cierre la pase a facturada.
           AND NOT EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros k WHERE k.preventa_id = p.id AND k.estado = 'finalizada')
         ORDER BY p.enviada_at
         LIMIT 60
      ) t
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.preventas_de_sala(p_branch bigint, p_dias integer DEFAULT 1)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object(
      'id', pv.id, 'codigo', 'V-' || lpad(pv.id::text, 6, '0'), 'estado', pv.estado, 'total', pv.total,
      'externo_ref', pv.externo_ref, 'customer_id', pv.customer_id, 'cliente', c.name,
      'enviada_por', pv.enviada_por, 'vendedor', em.name, 'enviada_at', pv.enviada_at, 'created_at', pv.created_at,
      'corregida_veces', pv.corregida_veces, 'error', pv.error, 'venta', pv.venta, 'avisos', pv.destino->'avisos',
      'factura', si.correlativo, 'facturada_at', pv.facturada_at, 'anulada_at', pv.anulada_at,
      'cobro_distinto', pv.cobro_distinto,
      'cobrada_at', (SELECT k.updated_at FROM public.cobro_kiosco_cobros k WHERE k.preventa_id = pv.id AND k.estado = 'finalizada'))
      ORDER BY pv.created_at DESC), '[]'::json)
    FROM public.preventas pv
    LEFT JOIN public.customers c ON c.id = pv.customer_id
    LEFT JOIN public.employees em ON em.id = pv.enviada_por
    LEFT JOIN public.sales_invoices si ON si.id = pv.sales_invoice_id
   WHERE pv.branch_id = p_branch AND pv.origen = 'directa'
     AND pv.created_at >= (date_trunc('day', now() AT TIME ZONE 'America/El_Salvador') - make_interval(days => greatest(coalesce(p_dias, 1), 1) - 1))
                           AT TIME ZONE 'America/El_Salvador');
END $function$;

NOTIFY pgrst, 'reload schema';
