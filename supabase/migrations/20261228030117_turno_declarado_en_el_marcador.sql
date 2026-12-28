SET lock_timeout = '5s';

-- El turno que alguien declara en el marcador se guarda como solicitud
-- SHIFT_EXCEPTION: la lista de tipos permitidos vuelve a incluirlo.
ALTER TABLE public.approval_requests DROP CONSTRAINT approval_requests_type_check;
ALTER TABLE public.approval_requests ADD CONSTRAINT approval_requests_type_check CHECK (type = ANY (ARRAY[
  'PERMISSION', 'VACATION', 'SICK_LEAVE', 'SCHEDULE_CHANGE', 'SHIFT_CHANGE', 'SHIFT_EXCEPTION', 'OTHER', 'PERMIT',
  'DISABILITY', 'OVERTIME', 'ADVANCE', 'CERTIFICATE', 'ANNULMENT_REQUEST', 'PAYMENT_CHANGE_REQUEST',
  'VENDOR_CHANGE_REQUEST', 'CLIENT_CHANGE_REQUEST', 'INVENTORY_TRANSFER_REQUEST', 'INVENTORY_TRANSFER_PUSH',
  'INVENTORY_DISCARD_REQUEST', 'INVENTORY_LOAD_REQUEST', 'MINMAX_CHANGE_REQUEST', 'CAJA_MOVIMIENTO_CHANGE',
  'ABONO_CREDITO_CHANGE', 'ABONO_APROBACION', 'DIST_DESCUENTO', 'CAJA_INGRESO_AUTORIZACION', 'DIST_INVALIDACION'
]::text[]));

-- Lo guarda, le avisa a Talento Humano y, si no se pudo guardar, lo anota para
-- Soporte y se lo dice al marcador en vez de lanzar.
CREATE OR REPLACE FUNCTION public.kiosco_declarar_turno(p_device_id uuid, p_device_token uuid, p_employee_id uuid, p_inicio text, p_fin text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_branch bigint;
    v_fecha  date := (current_timestamp AT TIME ZONE 'America/El_Salvador')::date;
    v_id     uuid;
    v_quien  text;
    v_sala   text;
    v_dest   uuid[];
BEGIN
    v_branch := public.kiosco_sucursal(p_device_id, p_device_token);
    IF v_branch IS NULL THEN
        RAISE EXCEPTION 'KIOSK_DEVICE_INVALID';
    END IF;

    IF NOT public.kiosco_cubre_empleado(p_employee_id, v_branch) THEN
        RAISE EXCEPTION 'KIOSK_EMPLEADO_FUERA_DE_SUCURSAL';
    END IF;

    IF public.employee_esta_bloqueado(p_employee_id) THEN
        RETURN json_build_object('ok', false, 'motivo', 'SIN_ACCESO');
    END IF;

    IF p_inicio !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR p_fin !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
        RAISE EXCEPTION 'KIOSK_HORA_INVALIDA';
    END IF;

    BEGIN
        INSERT INTO public.approval_requests (employee_id, approver_id, type, status, note, metadata)
        VALUES (
            p_employee_id, NULL, 'SHIFT_EXCEPTION', 'PENDING',
            'Turno declarado en el marcador. Lo revisa Talento Humano.',
            coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
                'date',          v_fecha,
                'declaredStart', p_inicio,
                'declaredEnd',   p_fin,
                'branchId',      v_branch
            )
        ) RETURNING id INTO v_id;
    EXCEPTION WHEN OTHERS THEN
        PERFORM public._errores_anotar('funcion', p_employee_id, v_branch, 'Marcador', 'declarar turno',
                                       'No se guardó el turno declarado: ' || SQLERRM,
                                       jsonb_build_object('inicio', p_inicio, 'fin', p_fin, 'codigo', SQLSTATE));
        RETURN json_build_object('ok', false, 'motivo', 'NO_GUARDADO');
    END;

    -- El aviso va aparte: si falla, el turno declarado queda guardado igual.
    BEGIN
        SELECT coalesce(e.nombre_corto, e.name) INTO v_quien FROM public.employees e WHERE e.id = p_employee_id;
        SELECT b.name INTO v_sala FROM public.branches b WHERE b.id = v_branch;
        -- Talento Humano: el cargo, por su id (11), como en el aviso de asistencia.
        SELECT array_agg(e.id) INTO v_dest FROM public.employees e
         WHERE e.status = 'ACTIVO' AND (e.role_id = 11 OR e.secondary_role_id = 11);
        IF v_dest IS NULL THEN
            RAISE EXCEPTION 'No hay nadie de Talento Humano activo para avisarle.';
        END IF;
        PERFORM public.notify_employees(v_dest, 'SYSTEM',
            coalesce(v_sala || ' · ', '') || 'Turno extra por confirmar',
            v_quien || ' marcó en su día libre. Horario que declaró: de '
              || public.hora_12(p_inicio::time) || ' a ' || public.hora_12(p_fin::time) || ' Confírmalo en Auditoría de tiempos.',
            '/auditoria-de-tiempos',
            jsonb_build_object('request_id', v_id, 'request_type', 'SHIFT_EXCEPTION'), true, v_branch::integer);
    EXCEPTION WHEN OTHERS THEN
        PERFORM public._errores_anotar('funcion', p_employee_id, v_branch, 'Marcador', 'avisar turno declarado',
                                       'No se avisó del turno declarado: ' || SQLERRM, jsonb_build_object('solicitud', v_id));
    END;

    RETURN json_build_object('ok', true);
END;
$function$;
