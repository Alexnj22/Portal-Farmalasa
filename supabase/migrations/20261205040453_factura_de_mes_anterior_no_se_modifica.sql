SET lock_timeout = '5s';

-- «No se puede modificar una venta del mes anterior, de ninguna forma» (2026-12-04):
-- ese mes ya se declaró. Parte de la definición viva; agrega el freno MES_ANTERIOR.
-- El mismo freno al aprobar vive en `aplicar-solicitud-facturacion`.
CREATE OR REPLACE FUNCTION public.validar_solicitud_facturacion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_estado text;
    v_id     bigint;
    v_branch bigint;
    v_fecha  date;
BEGIN
    IF NEW.type NOT IN ('ANNULMENT_REQUEST', 'PAYMENT_CHANGE_REQUEST',
                        'VENDOR_CHANGE_REQUEST', 'CLIENT_CHANGE_REQUEST') THEN
        RETURN NEW;
    END IF;

    -- Antes de mirar la factura: no depende de ella y el motivo es distinto.
    IF NEW.type = 'PAYMENT_CHANGE_REQUEST'
       AND lower(coalesce(NEW.metadata->>'new_pago', '')) = 'credito' THEN
        RAISE EXCEPTION 'PAGO_A_CREDITO_NO: una venta emitida no se puede pasar a crédito; hay que anularla y volver a facturarla.';
    END IF;

    BEGIN
        v_id := (NEW.metadata->>'invoice_id')::bigint;
    EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'SOLICITUD_SIN_FACTURA: la solicitud no identifica una factura.';
    END;

    IF v_id IS NULL THEN
        RAISE EXCEPTION 'SOLICITUD_SIN_FACTURA: la solicitud no identifica una factura.';
    END IF;

    -- La sala sale de la FACTURA, nunca del `metadata` que mandó el navegador.
    SELECT estado, branch_id, fecha INTO v_estado, v_branch, v_fecha FROM public.sales_invoices WHERE id = v_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FACTURA_NO_EXISTE: esa factura ya no está en el portal.';
    END IF;

    -- Ese mes ya se declaró: no admite ningún cambio.
    IF v_fecha < date_trunc('month', now() AT TIME ZONE 'America/El_Salvador')::date THEN
        RAISE EXCEPTION 'MES_ANTERIOR: esa venta es de un mes anterior. Ya no se puede modificar.';
    END IF;

    -- Una factura anulada no se anula otra vez, y tampoco se le cambia el
    -- cliente, la forma de pago ni el vendedor: ya no es un documento vivo.
    IF upper(coalesce(v_estado, '')) = 'NULA'
       OR (public.factura_esta_anulada(v_estado) AND NEW.type <> 'ANNULMENT_REQUEST') THEN
        RAISE EXCEPTION 'FACTURA_ANULADA: esa factura ya está anulada.';
    END IF;

    -- Sólo la anulación: el efectivo devuelto sale de una caja abierta de esa sala.
    IF NEW.type = 'ANNULMENT_REQUEST'
       AND NOT public.sala_con_caja_abierta(v_branch) THEN
        RAISE EXCEPTION 'CAJA_CERRADA: esa sucursal ya hizo su cierre del día. No hay caja de dónde descontar.';
    END IF;

    RETURN NEW;
END;
$function$;
