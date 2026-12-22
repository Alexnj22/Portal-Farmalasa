-- Rechazar o cancelar un paso a EFECTIVO que quedó sin confirmar (Revisión,
-- 2026-12-21). Aprobarlo manda el ingreso a la caja. Si la caja no contestó, el
-- movimiento sigue en tarjeta con `envio_intentado_at` y la caja puede tener el
-- efectivo: cerrar la solicitud ahí lo esconde del corte.
--
-- Lo rechaza operar-caja (`rechazar_correccion`), que aparta el movimiento y
-- mira la caja antes. Esta guarda frena a cualquier otro: una app vieja que
-- escribe la fila directo, o quien la pidió y la cancela.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.solicitud_efectivo_sin_confirmar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_intento timestamptz;
BEGIN
  -- El servidor ya miró la caja (operar-caja escribe con la llave de servicio).
  IF coalesce(auth.role(), 'postgres') IN ('service_role', 'postgres') THEN RETURN NEW; END IF;
  -- FOR UPDATE: la aprobación reclama ESTA fila. Así se ordenan: o ve el
  -- rechazo ya escrito, o acá se ve su intento.
  SELECT envio_intentado_at INTO v_intento
    FROM public.caja_movimientos_portal
   WHERE id::text = OLD.metadata->>'movimiento_portal'
     AND erp_movimiento_id IS NULL AND anulado_at IS NULL
     FOR UPDATE;
  IF v_intento IS NOT NULL THEN
    RAISE EXCEPTION 'Ese efectivo se mandó a la caja y no se sabe si entró. Actualiza el portal y recházala de nuevo: se revisa la caja antes.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.solicitud_efectivo_sin_confirmar() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_solicitud_efectivo_sin_confirmar ON public.approval_requests;
CREATE TRIGGER trg_solicitud_efectivo_sin_confirmar
  BEFORE UPDATE OF status ON public.approval_requests
  FOR EACH ROW
  WHEN (OLD.type = 'CAJA_MOVIMIENTO_CHANGE' AND OLD.status = 'PENDING'
        AND NEW.status IN ('REJECTED', 'CANCELLED')
        AND OLD.metadata->>'que' = 'FORMA' AND OLD.metadata->>'forma_nueva' = 'EFECTIVO')
  EXECUTE FUNCTION public.solicitud_efectivo_sin_confirmar();

-- cancelar_mi_solicitud: cuerpo vivo, con el mismo freno dicho para quien pidió.
CREATE OR REPLACE FUNCTION public.cancelar_mi_solicitud(p_solicitud uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_yo uuid := public.auth_employee_id();
    r    public.approval_requests;
BEGIN
    IF v_yo IS NULL THEN
        RAISE EXCEPTION 'Sin sesión.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO r FROM public.approval_requests WHERE id = p_solicitud FOR UPDATE;
    IF NOT FOUND OR r.employee_id IS DISTINCT FROM v_yo THEN
        RAISE EXCEPTION 'Sólo quien pidió la solicitud puede cancelarla.' USING ERRCODE = '42501';
    END IF;

    IF r.status <> 'PENDING' THEN
        RETURN json_build_object('ok', false, 'ya_resuelta', true, 'estado', r.status);
    END IF;

    IF r.type IN ('ABONO_APROBACION', 'CAJA_INGRESO_AUTORIZACION',
                  'INVENTORY_TRANSFER_PUSH', 'DIST_DESCUENTO', 'DIST_INVALIDACION') THEN
        RAISE EXCEPTION 'Esta solicitud no se cancela desde aquí: pide que la rechacen.';
    END IF;

    -- Un paso a EFECTIVO que ya se mandó a la caja (2026-12-21): puede haber
    -- entrado, y cancelarla lo escondería del corte.
    IF r.type = 'CAJA_MOVIMIENTO_CHANGE' AND r.metadata->>'que' = 'FORMA'
       AND r.metadata->>'forma_nueva' = 'EFECTIVO'
       AND EXISTS (SELECT 1 FROM public.caja_movimientos_portal m
                    WHERE m.id::text = r.metadata->>'movimiento_portal'
                      AND m.envio_intentado_at IS NOT NULL
                      AND m.erp_movimiento_id IS NULL AND m.anulado_at IS NULL) THEN
        RAISE EXCEPTION 'Ese efectivo ya se mandó a la caja y falta confirmarlo. No se puede cancelar: pide que la aprueben o la rechacen.';
    END IF;

    -- Mientras una edge function la está aplicando (arriendo de 3 minutos de
    -- `reclamar_solicitud`), cancelarla dejaría lo aplicado sin solicitud.
    IF r.metadata->>'aplicando_desde' IS NOT NULL
       AND (r.metadata->>'aplicando_desde')::timestamptz > now() - interval '180 seconds' THEN
        RAISE EXCEPTION 'La solicitud se está aplicando en este momento: espera un minuto.';
    END IF;

    UPDATE public.approval_requests
       SET status = 'CANCELLED', updated_at = now()
     WHERE id = p_solicitud;

    RETURN json_build_object('ok', true, 'estado', 'CANCELLED');
END;
$function$;
