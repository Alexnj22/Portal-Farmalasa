-- jsonb-agg: get_kiosk_coverage_employees devuelve sólo a quien cubre esa sucursal esa semana (un puñado de filas); ya era así y se conserva.
SET lock_timeout = '5s';

-- Freno: si alguna de las seis cambió desde que se leyó, no se pisa.
DO $h$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('esta_suspendido', '2d41e6cec663324f26d0d047eb905baf'),
    ('get_kiosk_boot_payload', '55061aa8c5fd4af964932ba1e93750d4'),
    ('get_kiosk_coverage_employees', 'fe70a6120f61e5dc137118b7b5947540'),
    ('kiosco_impedimento', '5f1e25c5b045c1176dbb072a7ce8d5b2'),
    ('kiosco_marcar', '9552bd001e6f87328d417182241cd3b6'),
    ('suspendidos_en', 'fa806d4079e793074701c85229669e09')
  ) v(nombre, huella) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = f.nombre
                     AND (md5(pg_get_functiondef(p.oid)) = f.huella OR p.prosrc ~ 'novedad_(cubre_el_dia|impide_marcar)')) THEN
      RAISE EXCEPTION '% cambió desde que se leyó: rehacer este archivo con armar.py', f.nombre;
    END IF;
  END LOOP;
END $h$;

-- ¿Esta novedad cubre este día? UNA sola regla para la planilla y el marcador
-- (2026-12-23). Antes cada función la escribía a su manera: una suspensión
-- revocada o un permiso por horas impedían marcar todo el día, y un permiso de
-- días sueltos sólo valía el primero.
--   · anulada o reemplazada: no cubre
--   · suspensión revocada (Art. 77): no cubre
--   · permiso por horas: no cubre el día, la persona trabaja
--   · permiso por días sueltos: sólo esos días
--   · sin fecha de fin: un solo día
-- Sin SET search_path a propósito: así Postgres la inserta en quien la llama.
CREATE OR REPLACE FUNCTION public.novedad_cubre_el_dia(p_tipo text, p_desde date, p_meta jsonb, p_fecha date)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_tipo IS NULL OR p_desde IS NULL OR p_fecha IS NULL THEN false
    WHEN coalesce(p_meta->>'status', '') IN ('CANCELLED', 'SUPERSEDED') OR coalesce(p_meta->>'applyStatus', '') = 'SKIPPED' THEN false
    WHEN p_tipo = 'SUSPENSION' AND coalesce(p_meta->'reclamo'->>'estado', '') = 'REVOCADA' THEN false
    WHEN p_tipo = 'PERMIT' AND (coalesce(p_meta->>'hours', '') NOT IN ('', '0', 'false') OR coalesce(p_meta->>'hoursOnly', '') NOT IN ('', '0', 'false')) THEN false
    WHEN p_tipo = 'PERMIT' AND jsonb_typeof(p_meta->'permissionDates') = 'array' AND p_meta->'permissionDates' <> '[]'::jsonb
      THEN (p_meta->'permissionDates') ? p_fecha::text
    ELSE p_desde <= p_fecha AND coalesce(nullif(left(p_meta->>'endDate', 10), ''), p_desde::text) >= p_fecha::text
  END
$$;

-- La novedad que impide marcar ese día, o NULL. El día en que la vacación
-- empieza o termina a media jornada SÍ se marca: esas horas se trabajan
-- (`diasDeVacacion` tampoco lo cuenta como día de vacación).
CREATE OR REPLACE FUNCTION public.novedad_impide_marcar(p_employee_id uuid, p_fecha date)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  RETURN (
    SELECT ev.type FROM public.employee_events ev
     WHERE ev.employee_id = p_employee_id
       AND ev.type IN ('VACATION', 'DISABILITY', 'PERMIT', 'SUSPENSION')
       AND public.novedad_cubre_el_dia(ev.type, ev.date, ev.metadata, p_fecha)
       AND NOT (ev.type = 'VACATION' AND (
             (ev.date = p_fecha AND nullif(ev.metadata->>'startTime', '') IS NOT NULL)
          OR (left(ev.metadata->>'endDate', 10) = p_fecha::text AND nullif(ev.metadata->>'endTime', '') IS NOT NULL)
          OR EXISTS (SELECT 1 FROM public.employee_events r
                      WHERE r.employee_id = p_employee_id AND r.type = 'VACATION_RECALL' AND r.date = p_fecha)))
     ORDER BY (ev.type = 'SUSPENSION') DESC, ev.date DESC LIMIT 1);
END $$;

-- Quién tiene justificado no venir ese día, y por qué: la solicitud aprobada,
-- la novedad de su historial o el plan de vacaciones confirmado. Una fila por
-- persona; la incapacidad manda sobre la vacación, y la vacación sobre el
-- permiso. La suspensión va aparte (`suspendidos_en`).
CREATE OR REPLACE FUNCTION public.ausencias_justificadas_en(p_fecha date)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  RETURN (
    WITH t AS (
      SELECT ev.employee_id, ev.type AS tipo, NULL::timestamptz AS desde_cuando FROM public.employee_events ev
       WHERE ev.type IN ('VACATION', 'DISABILITY', 'PERMIT')
         AND public.novedad_cubre_el_dia(ev.type, ev.date, ev.metadata, p_fecha)
      UNION ALL
      SELECT ar.employee_id, ar.type, ar.created_at FROM public.approval_requests ar
       WHERE ar.type IN ('VACATION', 'DISABILITY', 'PERMIT') AND ar.status = 'APPROVED'
         AND public.novedad_cubre_el_dia(ar.type,
               CASE WHEN left(coalesce(nullif(ar.metadata->>'startDate', ''), nullif(ar.metadata->>'date', ''), ar.metadata->'permissionDates'->>0), 10) ~ '^\d{4}-\d{2}-\d{2}$'
                    THEN left(coalesce(nullif(ar.metadata->>'startDate', ''), nullif(ar.metadata->>'date', ''), ar.metadata->'permissionDates'->>0), 10)::date END,
               ar.metadata, p_fecha)
      UNION ALL
      SELECT vp.employee_id, 'VACATION', coalesce(vp.updated_at, vp.created_at) FROM public.vacation_plans vp
       WHERE vp.status IN ('CONFIRMED', 'TAKEN') AND p_fecha BETWEEN vp.start_date AND vp.end_date
    ), u AS (
      SELECT DISTINCT ON (t.employee_id) t.employee_id, t.tipo FROM t
       WHERE t.employee_id IS NOT NULL
         -- Anulada o corregida en el historial: tampoco vale por la solicitud o
         -- el plan de antes. Uno posterior a la anulación sí vale.
         AND NOT (t.desde_cuando IS NOT NULL AND EXISTS (SELECT 1 FROM public.employee_events a
                   WHERE a.employee_id = t.employee_id AND a.type = t.tipo
                     AND a.metadata->>'status' IN ('CANCELLED', 'SUPERSEDED')
                     AND public.novedad_cubre_el_dia(a.type, a.date, a.metadata - 'status' - 'applyStatus', p_fecha)
                     AND t.desde_cuando <= CASE WHEN pg_input_is_valid(coalesce(a.metadata->>'cancelledAt', a.metadata->>'editedAt'), 'timestamptz')
                                                THEN coalesce(a.metadata->>'cancelledAt', a.metadata->>'editedAt')::timestamptz ELSE now() END))
         AND NOT (t.tipo = 'VACATION' AND EXISTS (SELECT 1 FROM public.employee_events r
                   WHERE r.employee_id = t.employee_id AND r.type = 'VACATION_RECALL' AND r.date = p_fecha))
       ORDER BY t.employee_id, array_position(ARRAY['DISABILITY', 'VACATION', 'PERMIT'], t.tipo)
    )
    SELECT coalesce(json_agg(to_json(u)), '[]'::json) FROM u);
END $$;

REVOKE EXECUTE ON FUNCTION public.novedad_cubre_el_dia(text, date, jsonb, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.novedad_cubre_el_dia(text, date, jsonb, date) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.novedad_impide_marcar(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.novedad_impide_marcar(uuid, date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.ausencias_justificadas_en(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ausencias_justificadas_en(date) TO service_role;

CREATE OR REPLACE FUNCTION public.esta_suspendido(p_employee_id uuid, p_fecha date DEFAULT NULL::date)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_fecha date := coalesce(p_fecha, (now() AT TIME ZONE 'America/El_Salvador')::date);
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.employee_events e
         WHERE e.employee_id = p_employee_id
           AND e.type = 'SUSPENSION'
           AND public.novedad_cubre_el_dia(e.type, e.date, e.metadata, v_fecha)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.suspendidos_en(p_fecha date DEFAULT NULL::date)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_fecha date := coalesce(p_fecha, (now() AT TIME ZONE 'America/El_Salvador')::date);
BEGIN
    RETURN (
        SELECT coalesce(json_agg(DISTINCT e.employee_id), '[]'::json)
          FROM public.employee_events e
         WHERE e.type = 'SUSPENSION'
           AND public.novedad_cubre_el_dia(e.type, e.date, e.metadata, v_fecha)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kiosco_impedimento(p_employee_id uuid, p_branch bigint, p_hoy date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_evento text;
  v_hasta  text;
BEGIN
  IF NOT public.kiosco_cubre_empleado(p_employee_id, p_branch) THEN
    RETURN jsonb_build_object('motivo', 'FUERA_DE_SUCURSAL');
  END IF;
  IF public.employee_esta_bloqueado(p_employee_id) THEN
    RETURN jsonb_build_object('motivo', 'SIN_ACCESO');
  END IF;
  IF public.esta_suspendido(p_employee_id, p_hoy) THEN
    SELECT coalesce(nullif(x.metadata->>'endDate', ''), x.date::text) INTO v_hasta
      FROM public.employee_events x
     WHERE x.employee_id = p_employee_id AND x.type = 'SUSPENSION' 
       AND public.novedad_cubre_el_dia(x.type, x.date, x.metadata, p_hoy)
     ORDER BY x.date DESC LIMIT 1;
    RETURN jsonb_build_object('motivo', 'SUSPENDIDO', 'hasta', v_hasta);
  END IF;
  v_evento := public.novedad_impide_marcar(p_employee_id, p_hoy);
  IF v_evento IS NOT NULL THEN
    RETURN jsonb_build_object('motivo', 'EVENTO_ACTIVO', 'evento', v_evento);
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.kiosco_marcar(p_device_id uuid, p_device_token uuid, p_employee_id uuid, p_tipo text, p_detalles jsonb DEFAULT '{}'::jsonb, p_momento timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_branch      bigint;
    v_branch_name text;
    v_device_name text;
    v_momento     timestamptz := now();
    v_detalles    jsonb := coalesce(p_detalles, '{}'::jsonb);
    v_previo      timestamptz;
    v_fila        public.attendance%ROWTYPE;
    v_nombre      text;
    v_evento      text;
    -- Ventana para la identificación y la autorización previas (minutos). Los
    -- formularios del kiosco (declarar horas, motivo de salida) toman tiempo.
    c_ventana     CONSTANT int := 10;
    -- Una salida más temprana que esto respecto del fin del turno se marca.
    c_tolerancia_salida CONSTANT int := 5;
    v_pide_aut    boolean;
    v_aut_cuando  timestamptz;
    v_local       timestamp;
    v_semana      date;
    v_dow         text;
    v_dia         jsonb;
    v_turno       jsonb;
    v_min         numeric;
    -- El día de la marca: el de hoy, o el de la marca que llega de la cola.
    v_hoy         date := (coalesce(p_momento, now()) AT TIME ZONE 'America/El_Salvador')::date;
    v_opc         jsonb;
    v_op          jsonb;
BEGIN
    v_branch := public.kiosco_sucursal(p_device_id, p_device_token);
    IF v_branch IS NULL THEN
        RAISE EXCEPTION 'KIOSK_DEVICE_INVALID';
    END IF;

    IF p_tipo IS NULL OR p_tipo NOT IN (
        'IN','OUT','OUT_LUNCH','IN_LUNCH','OUT_LACTATION','IN_LACTATION',
        'OUT_EARLY','OUT_BUSINESS','IN_RETURN','IN_EXTRA','OUT_EXTRA'
    ) THEN
        RAISE EXCEPTION 'KIOSK_TIPO_INVALIDO: %', p_tipo;
    END IF;

    IF NOT public.kiosco_cubre_empleado(p_employee_id, v_branch) THEN
        RAISE EXCEPTION 'KIOSK_EMPLEADO_FUERA_DE_SUCURSAL';
    END IF;

    -- Sin acceso al portal es sin acceso al kiosco. Va ANTES de todo lo demás:
    -- una persona bloqueada no marca, no importa qué diga su horario.
    IF public.employee_esta_bloqueado(p_employee_id) THEN
        RETURN json_build_object('ok', false, 'motivo', 'SIN_ACCESO');
    END IF;

    -- Vacaciones / incapacidad / permiso vigente: no se marca. El navegador ya
    -- lo frena, pero un frente desactualizado no puede ser la única barrera.
    v_evento := public.novedad_impide_marcar(p_employee_id, v_hoy);

    IF v_evento IS NOT NULL THEN
        RETURN json_build_object('ok', false, 'motivo', 'EVENTO_ACTIVO', 'evento', v_evento);
    END IF;

    -- Hora: la del servidor salvo que sea un marcaje recuperado de la cola.
    IF p_momento IS NOT NULL THEN
        IF p_momento > now() + interval '1 minute' THEN
            RAISE EXCEPTION 'KIOSK_MOMENTO_EN_EL_FUTURO';
        END IF;
        IF p_momento < now() - interval '72 hours' THEN
            RAISE EXCEPTION 'KIOSK_MOMENTO_DEMASIADO_VIEJO';
        END IF;
        v_momento  := p_momento;
        v_detalles := v_detalles || jsonb_build_object('recuperadoDeCola', true);
    END IF;

    -- Identificación comprobada en el SERVIDOR (auditoría 2026-12-12): sin
    -- esto, el token del equipo bastaba para marcar por cualquiera. Vale para
    -- todo equipo, marcador o mostrador. La cola sin red no se puede comprobar:
    -- pasa, marcada y a revisión de Talento Humano.
    IF p_momento IS NULL THEN
        IF NOT EXISTS (SELECT 1 FROM public.intentos_identidad i
                        WHERE i.objetivo = p_employee_id
                          AND i.proposito = 'KIOSCO_CARNE' AND i.exito
                          AND i.device_id = p_device_id
                          AND i.created_at > now() - make_interval(mins => c_ventana)) THEN
            IF public.sec_exige('kiosco_marca_identificada') THEN
                RETURN json_build_object('ok', false, 'motivo', 'SIN_IDENTIFICAR');
            END IF;
            v_detalles := v_detalles || jsonb_build_object('sinIdentificacionServidor', true);
        END IF;
    ELSE
        v_detalles := v_detalles || jsonb_build_object('sinIdentificacionServidor', true, 'pendingHRReview', true)
                    || CASE WHEN v_detalles ? 'skipReason' THEN '{}'::jsonb
                            ELSE jsonb_build_object('skipReason', 'Marcada sin internet: no se pudo confirmar el carné') END;
    END IF;

    -- La marca la decide el SERVIDOR (kiosco_opciones_de_marca). La cola sin
    -- red no se compara: el estado de ese momento ya no se reconstruye.
    IF p_momento IS NULL THEN
        v_opc := public.kiosco_opciones_de_marca(p_employee_id, v_branch, now());
        IF coalesce((v_opc->>'ok')::boolean, false) THEN
            -- Dos opciones del mismo tipo: la que pide la bandera que mandó el
            -- frente; si no mandó ninguna, la que no pide código.
            SELECT x INTO v_op FROM jsonb_array_elements(v_opc->'opciones') x
             WHERE x->>'tipo' = p_tipo
             ORDER BY (nullif(x->>'bandera', '') IS NOT NULL
                       AND coalesce(v_detalles ->> (x->>'bandera'), '') NOT IN ('', 'false', '0')) DESC,
                      coalesce((x->>'pide_autorizacion')::boolean, false)
             LIMIT 1;
            IF v_op IS NULL THEN
                IF public.sec_exige('kiosco_tipo_del_servidor') THEN
                    RETURN json_build_object('ok', false, 'motivo', 'TIPO_NO_PERMITIDO',
                                             'esperado', v_opc->>'tipo', 'opciones', v_opc->'opciones');
                END IF;
                INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity, branch_id)
                VALUES (p_employee_id, (SELECT e.name FROM public.employees e WHERE e.id = p_employee_id),
                        'KIOSCO_TIPO_FUERA_DE_OPCIONES', p_employee_id::text,
                        jsonb_build_object('recibido', p_tipo, 'esperado', v_opc->>'tipo', 'opciones', v_opc->'opciones'),
                        'KIOSK', 'WARNING', v_branch);
            END IF;
        END IF;
    END IF;

    -- Autorización comprobada en el SERVIDOR: las banderas las arma el
    -- navegador. Verdad de JavaScript (ausente, null, false, 0, '' = falso).
    v_pide_aut := p_tipo IN ('IN_EXTRA', 'OUT_EARLY')
               OR (public.sec_exige('kiosco_tipo_del_servidor') AND coalesce((v_op->>'pide_autorizacion')::boolean, false)
                   AND NOT (v_op->>'caso' = 'SALIDA_TARDE'
                            AND coalesce(v_detalles ->> 'authorizedLate', '') IN ('', 'false', '0')))
               OR EXISTS (SELECT 1 FROM unnest(ARRAY['authorizedEarly', 'extraTimeAuthorized', 'authorizedLate', 'authorizedAfterShift']) k
                           WHERE coalesce(v_detalles ->> k, '') NOT IN ('', 'false', '0'));
    IF v_op->>'caso' = 'SALIDA_TARDE' AND coalesce(v_detalles ->> 'authorizedLate', '') IN ('', 'false', '0') THEN
        v_detalles := v_detalles || jsonb_build_object('salidaTardeSinExtra', true);
    END IF;
    IF v_op->>'caso' = 'ENTRADA_TEMPRANA_DESDE_TURNO' THEN
        v_detalles := v_detalles || jsonb_build_object('cuentaDesdeTurno', true, 'cuentaDesde', v_op->>'cuenta_desde');
    END IF;
    IF v_op->>'caso' = 'ENTRADA_SIN_HORARIO' THEN
        v_detalles := v_detalles || jsonb_build_object('sinHorario', true, 'pendingHRReview', true)
                || CASE WHEN v_detalles ? 'skipReason' THEN '{}'::jsonb
                        ELSE jsonb_build_object('skipReason', 'Sin horario publicado') END;
    END IF;
    IF v_pide_aut THEN
        SELECT max(a.created_at) INTO v_aut_cuando
          FROM public.kiosk_pin_attempts a
         WHERE a.device_id = p_device_id AND a.employee_id = p_employee_id AND a.succeeded
           AND a.created_at > now() - make_interval(mins => c_ventana);
        IF v_aut_cuando IS NOT NULL AND p_momento IS NULL THEN
            v_detalles := v_detalles || jsonb_build_object('autorizacionServidor', jsonb_build_object('cuando', v_aut_cuando));
        ELSIF p_momento IS NULL
              AND coalesce(v_detalles ->> 'pinOmitido', '') NOT IN ('', 'false', '0')
              AND NOT coalesce((v_opc->>'puede_omitir')::boolean, true)
              AND public.sec_exige('kiosco_autorizacion_servidor') THEN
            -- «Sin código» con un jefe en turno aquí: no.
            RETURN json_build_object('ok', false, 'motivo', 'SIN_AUTORIZACION');
        ELSIF p_momento IS NOT NULL
           OR coalesce(v_detalles ->> 'pinOmitido', '') NOT IN ('', 'false', '0')
           OR coalesce(v_detalles ->> 'pendingVerification', '') NOT IN ('', 'false', '0') THEN
            v_detalles := v_detalles || jsonb_build_object('sinAutorizacionServidor', true, 'pendingHRReview', true)
                    || CASE WHEN v_detalles ? 'skipReason' THEN '{}'::jsonb
                            ELSE jsonb_build_object('skipReason', 'Sin código de autorización') END;
        ELSIF public.sec_exige('kiosco_autorizacion_servidor') THEN
            RETURN json_build_object('ok', false, 'motivo', 'SIN_AUTORIZACION');
        ELSE
            v_detalles := v_detalles || jsonb_build_object('sinAutorizacionServidor', true, 'pendingHRReview', true)
                    || CASE WHEN v_detalles ? 'skipReason' THEN '{}'::jsonb
                            ELSE jsonb_build_object('skipReason', 'Sin código de autorización') END;
        END IF;
    END IF;

    -- Salida antes del fin del turno: sólo se MARCA, nunca frena. El turno sale
    -- de turno_del_dia (gemelo de src/utils/turnoDelDia.js), con la cobertura
    -- de esta sucursal antes que el horario propio. Un turno que cruza la
    -- medianoche no se juzga. Cualquier error acá no puede impedir marcar.
    IF p_tipo = 'OUT' THEN
        BEGIN
            v_local  := v_momento AT TIME ZONE 'America/El_Salvador';
            v_semana := date_trunc('week', v_local)::date;
            v_dow    := extract(dow FROM v_local)::int::text;
            v_dia := coalesce(
                (SELECT c.schedule_data FROM public.schedule_coverage c
                  WHERE c.employee_id = p_employee_id AND c.week_start_date = v_semana
                    AND c.day_of_week = v_dow::int AND c.coverage_branch_id = v_branch
                  LIMIT 1),
                (SELECT r.schedule_data -> v_dow FROM public.employee_rosters r
                  WHERE r.employee_id = p_employee_id AND r.week_start_date = v_semana
                    AND r.status = 'PUBLISHED'
                  LIMIT 1));
            IF v_dia IS NOT NULL THEN
                v_turno := public.turno_del_dia(v_dia,
                    (SELECT to_jsonb(s) FROM public.shifts s
                      WHERE s.id::text = coalesce(v_dia ->> 'shiftId', v_dia ->> 'shift_id')));
                IF coalesce((v_turno ->> 'trabaja')::boolean, false)
                   AND NOT coalesce((v_turno ->> 'cruza')::boolean, false)
                   AND nullif(v_turno ->> 'fin', '') IS NOT NULL THEN
                    v_min := round(extract(epoch FROM ((v_turno ->> 'fin')::time - v_local::time)) / 60);
                    IF v_min > c_tolerancia_salida THEN
                        v_detalles := v_detalles || jsonb_build_object('salidaTemprana',
                            jsonb_build_object('minutos', v_min, 'fin_turno', v_turno ->> 'fin'));
                    END IF;
                END IF;
            END IF;
        EXCEPTION WHEN others THEN
            NULL;
        END;
    END IF;

    -- Duplicado: el mismo tipo dos veces en 3 minutos es un doble escaneo. El
    -- navegador ya lo mira, pero decide sobre su copia local — que puede estar
    -- vieja, o directamente vacía si otro equipo marcó primero.
    SELECT max(a.timestamp) INTO v_previo
      FROM public.attendance a
     WHERE a.employee_id = p_employee_id
       AND a.type = p_tipo
       -- A los dos lados: la cola sin red puede llegar en desorden.
       AND a.timestamp BETWEEN v_momento - interval '3 minutes' AND v_momento + interval '3 minutes';

    -- Regreso a menos de 2 minutos de salir a gestión: también doble escaneo.
    IF v_previo IS NULL AND p_tipo = 'IN_RETURN' THEN
        SELECT max(a.timestamp) INTO v_previo
          FROM public.attendance a
         WHERE a.employee_id = p_employee_id
           AND a.type = 'OUT_BUSINESS'
           AND a.timestamp > v_momento - interval '2 minutes'
           AND a.timestamp <= v_momento;
    END IF;

    IF v_previo IS NOT NULL THEN
        RETURN json_build_object('ok', false, 'motivo', 'DUPLICADO', 'previo', v_previo);
    END IF;

    SELECT b.name INTO v_branch_name FROM public.branches b WHERE b.id = v_branch;
    SELECT kd.device_name INTO v_device_name FROM public.kiosk_devices kd WHERE kd.id = p_device_id;
    SELECT e.name INTO v_nombre FROM public.employees e WHERE e.id = p_employee_id;

    -- La procedencia la escribe el servidor, no el navegador: hasta hoy viajaba
    -- en `details.audit_info` armada por `buildKioskAuditInfo`, que recibía la
    -- configuración con el nombre de parámetro equivocado (`kioskData` contra
    -- `kioskConfig`) y por eso guardaba sucursal, equipo y método en blanco en
    -- TODOS los marcajes.
    v_detalles := v_detalles || jsonb_build_object(
        'kiosco', jsonb_build_object(
            'branch_id',   v_branch,
            'branch_name', v_branch_name,
            'device_id',   p_device_id,
            'device_name', v_device_name
        )
    );

    INSERT INTO public.attendance (employee_id, timestamp, type, details)
    VALUES (p_employee_id, v_momento, p_tipo, v_detalles)
    RETURNING * INTO v_fila;

    INSERT INTO public.audit_logs
        (user_id, user_name, action, target_id, details, source, severity,
         branch_id, branch_name, device_name, input_method)
    VALUES (
        p_employee_id, v_nombre, 'REGISTRO_ASISTENCIA', p_employee_id::text,
        jsonb_build_object(
            'timeline_title', 'Marcación registrada',
            'dimension',      'OPERATIVE',
            'tipo_marcaje',   p_tipo,
            'momento',        v_momento
        ) || (v_detalles - 'kiosco'),
        'KIOSK',
        CASE WHEN v_detalles ? 'pinOmitido' OR v_detalles ? 'pendingVerification'
               OR v_detalles ? 'sinIdentificacionServidor' OR v_detalles ? 'sinAutorizacionServidor'
               OR v_detalles ? 'salidaTemprana' OR v_detalles ? 'sinHorario'
             THEN 'WARNING' ELSE 'INFO' END,
        v_branch, v_branch_name, v_device_name,
        nullif(v_detalles->>'inputMethod', '')
    );

    UPDATE public.kiosk_devices SET last_active_at = now() WHERE id = p_device_id;

    RETURN json_build_object('ok', true, 'marcaje', to_json(v_fila));
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_kiosk_boot_payload(p_device_id uuid, p_device_token uuid, p_week_start date)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_branch_id BIGINT;
  v_payload   JSON;
  v_prev_week date;
  -- El día de El Salvador: CURRENT_DATE es UTC y a las 6 p. m. ya era mañana.
  v_hoy       date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN
  SELECT branch_id INTO v_branch_id
  FROM public.kiosk_devices
  WHERE id = p_device_id
    AND public.kiosco_token_ok(device_token_hash, device_token, p_device_token) AND public.kiosco_vigente(token_vence_at, vigencia_desde, last_active_at)
    AND status = 'ACTIVE' AND revoked_at IS NULL;

  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'Marcador no encontrado o datos incorrectos';
  END IF;

  v_prev_week := p_week_start - INTERVAL '7 days';

  WITH padron AS (
    -- Quienes pueden marcar en este kiosco: los mismos dos conjuntos que
    -- 'employees' (abajo) y get_kiosk_coverage_employees.
    SELECT e.id, e.branch_id, lower(COALESCE(r.name, '')) AS cargo
      FROM (
        SELECT e.id FROM public.employees e
         WHERE e.branch_id = v_branch_id AND e.status = 'ACTIVO'
        UNION
        SELECT eb.employee_id FROM public.employee_branches eb
          JOIN public.employees emp ON emp.id = eb.employee_id
         WHERE eb.branch_id = v_branch_id AND emp.status = 'ACTIVO'
        UNION
        SELECT sc.employee_id FROM public.schedule_coverage sc
          JOIN public.employees emp ON emp.id = sc.employee_id
         WHERE sc.coverage_branch_id = v_branch_id
           AND sc.week_start_date = p_week_start
           AND UPPER(COALESCE(emp.status, 'ACTIVO')) <> 'INACTIVO'
      ) ids
      JOIN public.employees e ON e.id = ids.id
      LEFT JOIN public.roles r ON r.id = e.role_id
  )
  SELECT json_build_object(
    'shifts', (
      SELECT COALESCE(json_agg(s), '[]'::json)
      FROM public.shifts s
      WHERE (s.branch_id IS NULL OR s.branch_id = v_branch_id)
        AND s.is_active = true
    ),

    'announcements', (
      SELECT COALESCE(json_agg(json_build_object(
        'id',            a.id,
        'title',         a.title,
        'message',       a.message,
        'target_type',   a.target_type,
        'target_value',  a.target_value,
        'priority',      a.priority,
        'read_by',       a.read_by,
        'prev_read_by',  a.prev_read_by,
        'created_by',    a.created_by,
        'edited_at',     a.edited_at,
        'scheduled_for', a.scheduled_for,
        'metadata',      a.metadata,
        'is_archived',   a.is_archived
      )), '[]'::json)
      FROM public.announcements a
      WHERE a.is_archived = false
        AND (
          a.target_type = 'GLOBAL'
          OR (a.target_type = 'BRANCH' AND EXISTS (
                SELECT 1 FROM padron p WHERE p.branch_id::text = a.target_value #>> '{}'))
          OR (a.target_type = 'ROLE' AND EXISTS (
                SELECT 1 FROM padron p WHERE p.cargo = lower(a.target_value #>> '{}')))
          OR (a.target_type = 'EMPLOYEE' AND EXISTS (
                SELECT 1 FROM padron p
                 WHERE CASE WHEN jsonb_typeof(a.target_value) = 'array'
                            THEN a.target_value ? p.id::text
                            ELSE p.id::text = a.target_value #>> '{}' END))
        )
    ),

    'employees', (
      SELECT COALESCE(json_agg(json_build_object(
        'id',                e.id,
        'name',              COALESCE(e.name, e.first_names || ' ' || e.last_names),
        'first_names',       e.first_names,
        'last_names',        e.last_names,
        'branch_id',         e.branch_id,
        'photo_url',         e.photo_url,
        'birth_date',        e.birth_date,
        'role_id',           e.role_id,
        'secondary_role_id', e.secondary_role_id,
        'role',              main_r.name,
        'secondary_role',    sec_r.name,
        'weekly_roster', COALESCE(
          NULLIF(er.schedule_data, '{}'::jsonb),
          er_prev.schedule_data,
          '{}'::jsonb
        ),
        'has_roster', (er.id IS NOT NULL OR er_prev.id IS NOT NULL),
        'active_event_type', coalesce(public.novedad_impide_marcar(e.id, v_hoy), (
          SELECT ev.type
          FROM public.employee_events ev
          WHERE ev.employee_id = e.id AND ev.type = 'SUPPORT'
            AND public.novedad_cubre_el_dia(ev.type, ev.date, ev.metadata, v_hoy)
          LIMIT 1
        ))
      )), '[]'::json)
      FROM (
        SELECT e.id
        FROM public.employees e
        WHERE e.branch_id = v_branch_id AND e.status = 'ACTIVO'
        UNION
        SELECT eb.employee_id AS id
        FROM public.employee_branches eb
        JOIN public.employees emp ON emp.id = eb.employee_id
        WHERE eb.branch_id = v_branch_id AND emp.status = 'ACTIVO'
      ) AS emp_ids
      JOIN public.employees e ON e.id = emp_ids.id
      LEFT JOIN public.roles main_r ON e.role_id = main_r.id
      LEFT JOIN public.roles sec_r  ON e.secondary_role_id = sec_r.id
      LEFT JOIN public.employee_rosters er
             ON e.id = er.employee_id AND er.week_start_date = p_week_start AND er.status = 'PUBLISHED'
      LEFT JOIN public.employee_rosters er_prev
             ON e.id = er_prev.employee_id AND er_prev.week_start_date = v_prev_week AND er_prev.status = 'PUBLISHED'
    ),

    'branches', (
      SELECT COALESCE(json_agg(b), '[]'::json)
      FROM (SELECT id, name FROM public.branches ORDER BY name) b
    ),

    'holidays', (
      SELECT COALESCE(json_agg(h), '[]'::json)
      FROM public.holidays h
      WHERE EXTRACT(YEAR FROM h.holiday_date) = EXTRACT(YEAR FROM CURRENT_DATE)
         OR h.is_recurring = true
    )
  ) INTO v_payload;

  RETURN v_payload;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_kiosk_coverage_employees(p_device_id uuid, p_device_token uuid, p_week_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_branch_id BIGINT;
    v_hoy       date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN
    SELECT branch_id INTO v_branch_id
    FROM public.kiosk_devices
    WHERE id = p_device_id
      AND public.kiosco_token_ok(device_token_hash, device_token, p_device_token) AND public.kiosco_vigente(token_vence_at, vigencia_desde, last_active_at)
      AND COALESCE(status, 'ACTIVE') = 'ACTIVE'
      AND revoked_at IS NULL;

    IF v_branch_id IS NULL THEN
        RAISE EXCEPTION 'KIOSK_DEVICE_INVALID';
    END IF;

    RETURN (
        SELECT COALESCE(jsonb_agg(emp_data), '[]'::jsonb)
        FROM (
            SELECT jsonb_build_object(
                'id',              e.id,
                'name',            e.name,
                'photo_url',       e.photo_url,
                'status',          e.status,
                'branch_id',       e.branch_id,
                'role',            COALESCE(r.name, ''),
                'secondary_role',  COALESCE(sr.name, ''),
                'exceptions',      COALESCE(e.exceptions, '[]'::jsonb),
                'has_roster',      true,
                'active_event_type', coalesce(public.novedad_impide_marcar(e.id, v_hoy), (
                    SELECT ee.type
                    FROM   public.employee_events ee
                    WHERE  ee.employee_id = e.id AND ee.type = 'INDUCTION'
                      AND  public.novedad_cubre_el_dia(ee.type, ee.date, ee.metadata, v_hoy)
                    LIMIT  1
                )),
                'weekly_roster',
                    COALESCE(
                        (SELECT er.schedule_data
                         FROM   public.employee_rosters er
                         WHERE  er.employee_id    = e.id
                           AND  er.week_start_date = p_week_start
                         ORDER BY (er.status = 'PUBLISHED') DESC
                         LIMIT  1),
                        '{}'::jsonb
                    )
                    ||
                    COALESCE(
                        (SELECT jsonb_object_agg(sc2.day_of_week::text, sc2.schedule_data)
                         FROM   public.schedule_coverage sc2
                         WHERE  sc2.employee_id        = e.id
                           AND  sc2.coverage_branch_id = v_branch_id
                           AND  sc2.week_start_date    = p_week_start),
                        '{}'::jsonb
                    )
            ) AS emp_data
            FROM (
                SELECT DISTINCT employee_id
                FROM   public.schedule_coverage
                WHERE  coverage_branch_id = v_branch_id
                  AND  week_start_date    = p_week_start
            ) covered
            JOIN public.employees_safe e ON e.id = covered.employee_id
            LEFT JOIN public.roles r  ON r.id  = e.role_id
            LEFT JOIN public.roles sr ON sr.id = e.secondary_role_id
            WHERE UPPER(COALESCE(e.status, 'ACTIVO')) <> 'INACTIVO'
        ) sub
    );
END;
$function$;
