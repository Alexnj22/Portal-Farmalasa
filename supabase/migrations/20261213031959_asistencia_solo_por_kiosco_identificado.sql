SET lock_timeout = '5s';
-- Auditoría de asistencia (2026-12-12). Decisiones del usuario: los
-- interruptores nacen en 'exigir'; Talento Humano sí corrige sus propias
-- marcaciones. Medido antes: `attendance` vacía en producción (0 filas, 0
-- REGISTRO_ASISTENCIA en audit_logs): nadie marca todavía, cerrar no rompe a
-- nadie. Marcha atrás de cada freno: su fila de security_config a 'observar'.
--   1) asistencia_solo_kiosco: nadie inserta su PROPIA marcación por REST; se
--      marca por kiosco_marcar (DEFINER). La rama time_audit queda igual.
--   2) kiosco_marca_identificada: kiosco_marcar exige una identificación
--      exitosa (kiosco_identificar) del mismo empleado en el MISMO equipo, de
--      cualquier tipo (marcador o mostrador), en los últimos c_ventana minutos.
--      kiosco_autorizacion_servidor: una marca que pide autorización (IN_EXTRA,
--      OUT_EARLY o una bandera authorized*/extraTimeAuthorized) exige un
--      verify_kiosk_authorization exitoso del mismo equipo y empleado. Las vías
--      de revisión que ya existían (pinOmitido, pendingVerification, la cola
--      sin red) pasan, pero quedan con pendingHRReview.
--   4) kiosk_devices: insertar/editar un equipo exige alcance de sucursal.
--   5) Un OUT antes del fin del turno queda con `salidaTemprana` (sólo marca).

INSERT INTO public.security_config (key, estado, nota) VALUES
  ('asistencia_solo_kiosco', 'exigir', 'Nadie inserta su propia marcación directo: sólo por el kiosco. Talento Humano corrige por time_audit.'),
  ('kiosco_marca_identificada', 'exigir', 'kiosco_marcar exige una identificación por carné del mismo empleado en el mismo equipo, reciente.'),
  ('kiosco_autorizacion_servidor', 'exigir', 'Una marca que pide autorización exige un verify_kiosk_authorization exitoso del mismo equipo y empleado.')
ON CONFLICT (key) DO NOTHING;

-- 1)
DROP POLICY IF EXISTS attendance_insert ON public.attendance;
CREATE POLICY attendance_insert ON public.attendance FOR INSERT TO authenticated
WITH CHECK (
  ((employee_id = (SELECT public.auth_employee_id())) AND NOT (SELECT public.sec_exige('asistencia_solo_kiosco')))
  OR ((SELECT public.auth_has_module_permission('time_audit', 'can_edit'))
      AND (((SELECT public.auth_module_scope('time_audit')) = 'ALL')
           OR EXISTS (SELECT 1 FROM public.employees e
                       WHERE e.id = attendance.employee_id
                         AND e.branch_id = (SELECT public.auth_employee_branch_id()))))
);

-- 4)
DROP POLICY IF EXISTS kiosk_devices_insert ON public.kiosk_devices;
CREATE POLICY kiosk_devices_insert ON public.kiosk_devices FOR INSERT TO authenticated
WITH CHECK ((SELECT public.auth_can_edit_any(ARRAY['branches']))
            AND ((SELECT public.auth_module_scope('branches')) = 'ALL'
                 OR branch_id = (SELECT public.auth_employee_branch_id())));
DROP POLICY IF EXISTS kiosk_devices_update ON public.kiosk_devices;
CREATE POLICY kiosk_devices_update ON public.kiosk_devices FOR UPDATE TO authenticated
USING ((SELECT public.auth_can_edit_any(ARRAY['branches']))
       AND ((SELECT public.auth_module_scope('branches')) = 'ALL'
            OR branch_id = (SELECT public.auth_employee_branch_id())))
WITH CHECK ((SELECT public.auth_can_edit_any(ARRAY['branches']))
            AND ((SELECT public.auth_module_scope('branches')) = 'ALL'
                 OR branch_id = (SELECT public.auth_employee_branch_id())));

-- 2) y 5): kiosco_marcar desde su definición VIVA.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_marcar(uuid,uuid,uuid,text,jsonb,timestamptz)'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$    v_evento      text;
BEGIN$q$,
     $q$    v_evento      text;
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
BEGIN$q$),
    ($q$    -- Duplicado: el mismo tipo dos veces en 3 minutos es un doble escaneo.$q$,
     $q$    -- Identificación comprobada en el SERVIDOR (auditoría 2026-12-12): sin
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
        v_detalles := v_detalles || jsonb_build_object('sinIdentificacionServidor', true, 'pendingHRReview', true);
    END IF;

    -- Autorización comprobada en el SERVIDOR: las banderas las arma el
    -- navegador. Verdad de JavaScript (ausente, null, false, 0, '' = falso).
    v_pide_aut := p_tipo IN ('IN_EXTRA', 'OUT_EARLY')
               OR EXISTS (SELECT 1 FROM unnest(ARRAY['authorizedEarly', 'extraTimeAuthorized', 'authorizedLate', 'authorizedAfterShift']) k
                           WHERE coalesce(v_detalles ->> k, '') NOT IN ('', 'false', '0'));
    IF v_pide_aut THEN
        SELECT max(a.created_at) INTO v_aut_cuando
          FROM public.kiosk_pin_attempts a
         WHERE a.device_id = p_device_id AND a.employee_id = p_employee_id AND a.succeeded
           AND a.created_at > now() - make_interval(mins => c_ventana);
        IF v_aut_cuando IS NOT NULL AND p_momento IS NULL THEN
            v_detalles := v_detalles || jsonb_build_object('autorizacionServidor', jsonb_build_object('cuando', v_aut_cuando));
        ELSIF p_momento IS NOT NULL
           OR coalesce(v_detalles ->> 'pinOmitido', '') NOT IN ('', 'false', '0')
           OR coalesce(v_detalles ->> 'pendingVerification', '') NOT IN ('', 'false', '0') THEN
            v_detalles := v_detalles || jsonb_build_object('sinAutorizacionServidor', true, 'pendingHRReview', true);
        ELSIF public.sec_exige('kiosco_autorizacion_servidor') THEN
            RETURN json_build_object('ok', false, 'motivo', 'SIN_AUTORIZACION');
        ELSE
            v_detalles := v_detalles || jsonb_build_object('sinAutorizacionServidor', true, 'pendingHRReview', true);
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

    -- Duplicado: el mismo tipo dos veces en 3 minutos es un doble escaneo.$q$),
    ($q$CASE WHEN v_detalles ? 'pinOmitido' OR v_detalles ? 'pendingVerification'$q$,
     $q$CASE WHEN v_detalles ? 'pinOmitido' OR v_detalles ? 'pendingVerification'
               OR v_detalles ? 'sinIdentificacionServidor' OR v_detalles ? 'sinAutorizacionServidor'
               OR v_detalles ? 'salidaTemprana'$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'kiosco_marcar no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
