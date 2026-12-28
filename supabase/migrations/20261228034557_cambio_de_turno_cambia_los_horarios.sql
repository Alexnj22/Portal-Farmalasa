SET lock_timeout = '5s';

-- Cómo queda el día de cada quien si se aprueba un cambio de turno, o por qué no
-- se puede. Interna: la usan la vista previa y la aprobación, así lo que se ve
-- antes de aprobar es lo que se guarda.
CREATE OR REPLACE FUNCTION public.cambio_de_turno_plan(p_solicitud uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r        public.approval_requests;
  v_a      uuid;
  v_b      uuid;
  v_fecha  date;
  v_ahora  timestamp := now() AT TIME ZONE 'America/El_Salvador';
  v_lunes  date;
  v_dow    text;
  v_ids    uuid[];
  v_id     uuid;
  v_nom    text;
  v_nombres text[] := '{}';
  v_dias   jsonb[] := '{}';
  v_turnos jsonb[] := '{}';
  v_dia    jsonb;
  v_turno  jsonb;
  v_tipo   text;
  v_estado text;
  v_nuevo  jsonb[] := '{}';
  v_otros  int;
  v_res    jsonb := '[]'::jsonb;
  -- La lactancia es de la persona, no del turno: nunca se intercambia.
  c_propias constant text[] := ARRAY['hasLactation','lactationStart','lactationMinutes','lactation2Start','lactation2Minutes',
                                     'lactation_start','exceptionNote','exceptionDate'];
BEGIN
  SELECT * INTO r FROM public.approval_requests WHERE id = p_solicitud;
  IF NOT FOUND OR r.type <> 'SHIFT_CHANGE' THEN
    RETURN jsonb_build_object('puede', false, 'motivo', 'Este cambio de turno ya no existe.');
  END IF;
  IF NOT pg_input_is_valid(coalesce(r.metadata->>'targetEmployeeId', ''), 'uuid')
     OR NOT pg_input_is_valid(coalesce(r.metadata->>'date', ''), 'date') THEN
    RETURN jsonb_build_object('puede', false, 'motivo', 'A la solicitud le falta la fecha o la otra persona. Hay que hacerla de nuevo.');
  END IF;
  v_a := r.employee_id;
  v_b := (r.metadata->>'targetEmployeeId')::uuid;
  v_fecha := (r.metadata->>'date')::date;
  IF v_a = v_b THEN
    RETURN jsonb_build_object('puede', false, 'motivo', 'El cambio tiene que ser con otra persona.');
  END IF;
  IF v_fecha < v_ahora::date THEN
    RETURN jsonb_build_object('puede', false, 'motivo', 'Ese día ya pasó. Rechaza la solicitud; si el cambio se hizo, lo corrige Talento Humano.');
  END IF;
  IF (SELECT count(*) FROM public.employees e WHERE e.id IN (v_a, v_b) AND e.branch_id IS NOT NULL
       AND e.branch_id = (SELECT x.branch_id FROM public.employees x WHERE x.id = v_a)) <> 2 THEN
    RETURN jsonb_build_object('puede', false, 'motivo', 'Los dos tienen que ser de la misma sucursal.');
  END IF;
  v_lunes := v_fecha - (extract(isodow FROM v_fecha)::int - 1);
  v_dow   := extract(dow FROM v_fecha)::int::text;
  v_ids   := ARRAY[v_a, v_b];

  FOREACH v_id IN ARRAY v_ids LOOP
    SELECT split_part(btrim(e.name), ' ', 1), e.status INTO v_nom, v_estado FROM public.employees e WHERE e.id = v_id;
    IF v_nom IS NULL OR v_estado IS DISTINCT FROM 'ACTIVO' THEN
      RETURN jsonb_build_object('puede', false, 'motivo', concat(coalesce(v_nom, 'Esa persona'), ' ya no está en el personal activo.'));
    END IF;

    v_tipo := coalesce(
      (SELECT x->>'tipo' FROM json_array_elements(public.ausencias_justificadas_en(v_fecha)) x
        WHERE x->>'employee_id' = v_id::text LIMIT 1),
      public.novedad_impide_marcar(v_id, v_fecha));
    IF v_tipo IS NOT NULL THEN
      RETURN jsonb_build_object('puede', false, 'motivo', concat(v_nom, ' ',
        CASE v_tipo WHEN 'VACATION' THEN 'está de vacaciones' WHEN 'DISABILITY' THEN 'tiene incapacidad'
                    WHEN 'PERMIT' THEN 'tiene permiso' ELSE 'no puede trabajar' END, ' ese día.'));
    END IF;
    IF EXISTS (SELECT 1 FROM public.employee_events ev
                WHERE ev.employee_id = v_id AND ev.type = 'VACATION_RECALL' AND ev.date = v_fecha
                  AND coalesce(ev.metadata->>'status', '') <> 'CANCELLED') THEN
      RETURN jsonb_build_object('puede', false, 'motivo', concat(v_nom, ' tiene autorizado un ingreso en vacaciones ese día.'));
    END IF;
    IF EXISTS (SELECT 1 FROM public.schedule_coverage c
                WHERE c.employee_id = v_id AND c.week_start_date = v_lunes AND c.day_of_week::text = v_dow) THEN
      RETURN jsonb_build_object('puede', false, 'motivo', concat(v_nom, ' apoya en otra sucursal ese día.'));
    END IF;

    SELECT ro.schedule_data->v_dow INTO v_dia FROM public.employee_rosters ro
     WHERE ro.employee_id = v_id AND ro.week_start_date = v_lunes AND ro.status = 'PUBLISHED';
    IF v_dia IS NULL OR jsonb_typeof(v_dia) <> 'object' THEN
      RETURN jsonb_build_object('puede', false, 'motivo', concat('El horario de ', v_nom, ' para ese día no está publicado.'));
    END IF;
    IF public.jsonb_es_verdadero(v_dia->'hasLactation') THEN
      RETURN jsonb_build_object('puede', false, 'motivo',
        concat(v_nom, ' tiene pausa de lactancia ese día, y esa pausa no se cambia con el turno. El cambio se hace en Horarios.'));
    END IF;
    v_turno := NULL;
    IF coalesce(v_dia->>'shiftId', '') ~ '^[0-9]+$' THEN
      SELECT to_jsonb(s) INTO v_turno FROM public.shifts s WHERE s.id::text = v_dia->>'shiftId';
    END IF;
    -- El día de hoy se cambia sólo si nadie empezó.
    IF v_fecha = v_ahora::date THEN
      IF EXISTS (SELECT 1 FROM public.attendance m
                  WHERE m.employee_id = v_id AND m.type = 'IN'
                    AND (m."timestamp" AT TIME ZONE 'America/El_Salvador')::date = v_fecha) THEN
        RETURN jsonb_build_object('puede', false, 'motivo', concat(v_nom, ' ya marcó entrada hoy.'));
      END IF;
      IF (public.turno_del_dia(v_dia, v_turno)->>'inicio')::time <= v_ahora::time THEN
        RETURN jsonb_build_object('puede', false, 'motivo', concat('El turno de ', v_nom, ' ya empezó.'));
      END IF;
    END IF;
    v_nombres := v_nombres || v_nom;
    v_dias    := v_dias || v_dia;
    v_turnos  := v_turnos || public.turno_del_dia(v_dia, v_turno);
  END LOOP;

  IF NOT (v_turnos[1]->>'trabaja')::boolean AND NOT (v_turnos[2]->>'trabaja')::boolean THEN
    RETURN jsonb_build_object('puede', false, 'motivo', 'Los dos tienen libre ese día: no hay turno que cambiar.');
  END IF;

  FOR i IN 1..2 LOOP
    v_nuevo[i] := (v_dias[3 - i] - c_propias)
      || jsonb_build_object('hasLactation', false, 'lactationStart', NULL,
           'exceptionNote', concat('Cambio de turno con ', v_nombres[3 - i]), 'exceptionDate', v_fecha);
    -- Los otros seis días que trabaja: con el nuevo, ¿le queda alguno de descanso?
    SELECT count(*) INTO v_otros
      FROM public.employee_rosters ro
      CROSS JOIN LATERAL jsonb_each(ro.schedule_data) d(k, dia)
      LEFT JOIN public.shifts s ON s.id::text = d.dia->>'shiftId'
     WHERE ro.employee_id = v_ids[i] AND ro.week_start_date = v_lunes AND ro.status = 'PUBLISHED' AND d.k <> v_dow
       AND (public.turno_del_dia(d.dia, to_jsonb(s))->>'trabaja')::boolean;
    v_res := v_res || jsonb_build_object('employee_id', v_ids[i],
      'sin_descanso', v_otros >= 6 AND (v_turnos[3 - i]->>'trabaja')::boolean AND NOT (v_turnos[i]->>'trabaja')::boolean, 'antes', v_turnos[i], 'despues', v_turnos[3 - i],
                                         'dia_antes', v_dias[i], 'dia', v_nuevo[i]);
  END LOOP;
  RETURN jsonb_build_object('puede', true, 'fecha', v_fecha, 'lunes', v_lunes, 'dow', v_dow, 'personas', v_res,
    -- ¿La otra persona ya lo aceptó?
    'aceptado', EXISTS (SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(r.approvals) WHEN 'array' THEN r.approvals ELSE '[]'::jsonb END) a
                         WHERE a->>'approverId' = v_b::text));
END;
$function$;

-- Aprobar y cambiar los dos horarios: todo o nada. Interna; quién puede lo
-- decide la función que la llama.
CREATE OR REPLACE FUNCTION public.cambio_de_turno_aplicar(p_solicitud uuid, p_nota text, p_aprobaciones jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r      public.approval_requests;
  v_plan jsonb;
  v_p    jsonb;
  v_n    int;
  v_sin  boolean;
BEGIN
  SELECT * INTO r FROM public.approval_requests WHERE id = p_solicitud FOR UPDATE;
  -- Siempre en el mismo orden, para que dos cambios cruzados no se traben.
  PERFORM 1 FROM public.employee_rosters ro
    WHERE ro.employee_id::text IN (r.employee_id::text, r.metadata->>'targetEmployeeId')
      AND pg_input_is_valid(coalesce(r.metadata->>'date', ''), 'date')
      AND ro.week_start_date = date_trunc('week', (r.metadata->>'date')::date)::date
    ORDER BY ro.employee_id FOR UPDATE;

  v_plan := public.cambio_de_turno_plan(p_solicitud);
  IF NOT (v_plan->>'puede')::boolean THEN
    RAISE EXCEPTION '%', v_plan->>'motivo' USING ERRCODE = 'P0001';
  END IF;

  -- Queda anotado si se aprobó sin que la otra persona lo aceptara.
  v_sin := NOT (v_plan->>'aceptado')::boolean
           AND public.auth_employee_id()::text IS DISTINCT FROM r.metadata->>'targetEmployeeId';

  FOR v_p IN SELECT * FROM jsonb_array_elements(v_plan->'personas') LOOP
    UPDATE public.employee_rosters
       SET schedule_data = schedule_data || jsonb_build_object(v_plan->>'dow', v_p->'dia'), updated_at = now()
     WHERE employee_id = (v_p->>'employee_id')::uuid AND week_start_date = (v_plan->>'lunes')::date AND status = 'PUBLISHED';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'No se pudo guardar el horario. El cambio no se aprobó.' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.employee_events (employee_id, type, date, note, metadata)
    VALUES ((v_p->>'employee_id')::uuid, 'SHIFT_CHANGE', (v_plan->>'fecha')::date, r.note,
            jsonb_build_object('fromRequest', r.id, 'approvedBy', public.auth_employee_id(),
              'conEmpleado', CASE WHEN v_p->>'employee_id' = r.employee_id::text THEN r.metadata->>'targetEmployeeId' ELSE r.employee_id::text END,
              'antes', v_p->'antes', 'despues', v_p->'despues', 'dia_antes', v_p->'dia_antes')
              || CASE WHEN v_sin THEN '{"sinAceptacion": true}'::jsonb ELSE '{}'::jsonb END);
  END LOOP;

  UPDATE public.approval_requests
     SET status = 'APPROVED', approver_note = nullif(btrim(coalesce(p_nota, '')), ''), approvals = p_aprobaciones, updated_at = now(),
         metadata = CASE WHEN v_sin THEN metadata || '{"sinAceptacion": true}'::jsonb ELSE metadata END
   WHERE id = p_solicitud;
  RETURN jsonb_build_object('ok', true, 'estado', 'APPROVED', 'personas',
    (SELECT jsonb_agg(x - 'dia' - 'dia_antes') FROM jsonb_array_elements(v_plan->'personas') x)); -- jsonb-agg: siempre dos personas
END;
$function$;

-- ¿La sesión puede dar la aprobación final de esta solicitud?
CREATE OR REPLACE FUNCTION public.cambio_de_turno_puede_cerrar(p_empleado uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'extensions'
AS $function$
  SELECT public.auth_no_bloqueado()
     AND p_empleado IS DISTINCT FROM public.auth_employee_id()
     AND public.auth_has_module_permission('requests_personales', 'can_approve')
     AND CASE public.auth_module_scope('requests_personales')
           WHEN 'ALL' THEN true WHEN 'MINE' THEN false
           ELSE EXISTS (SELECT 1 FROM public.employees e WHERE e.id = p_empleado AND e.branch_id = public.auth_employee_branch_id()) END;
$function$;

-- La vista previa: para quien la pidió, la otra persona y quien puede aprobarla.
CREATE OR REPLACE FUNCTION public.ver_cambio_de_turno(p_solicitud uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo   uuid := public.auth_employee_id();
  r      public.approval_requests;
  v_plan jsonb;
BEGIN
  SELECT * INTO r FROM public.approval_requests WHERE id = p_solicitud AND type = 'SHIFT_CHANGE';
  IF v_yo IS NULL OR NOT public.auth_no_bloqueado() OR r.id IS NULL
     OR NOT coalesce(coalesce(v_yo = r.employee_id, false) OR coalesce(v_yo = r.approver_id, false)
             OR coalesce(v_yo::text = r.metadata->>'targetEmployeeId', false)
             OR coalesce(public.cambio_de_turno_puede_cerrar(r.employee_id), false), false) THEN
    RAISE EXCEPTION 'No puedes ver este cambio de turno.' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'PENDING' THEN RETURN jsonb_build_object('ya_resuelta', true); END IF;
  v_plan := public.cambio_de_turno_plan(p_solicitud);
  IF NOT (v_plan->>'puede')::boolean THEN RETURN v_plan; END IF;
  RETURN jsonb_build_object('puede', true, 'fecha', v_plan->'fecha',
    'falta_aceptar', NOT (v_plan->>'aceptado')::boolean AND v_yo::text IS DISTINCT FROM r.metadata->>'targetEmployeeId', 'personas',
    (SELECT jsonb_agg(x - 'dia' - 'dia_antes') FROM jsonb_array_elements(v_plan->'personas') x)); -- jsonb-agg: siempre dos personas
END;
$function$;

-- La aprobación final: de quien tiene el permiso, o de la otra persona del
-- cambio cuando es jefatura o subjefatura (o no hay nadie más que la cierre).
CREATE OR REPLACE FUNCTION public.aprobar_cambio_de_turno(p_solicitud uuid, p_nivel integer, p_nota text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
  r public.approval_requests;
BEGIN
  SELECT * INTO r FROM public.approval_requests WHERE id = p_solicitud FOR UPDATE;
  IF v_yo IS NULL OR NOT public.auth_no_bloqueado() OR r.id IS NULL OR r.type <> 'SHIFT_CHANGE' OR r.employee_id = v_yo
     OR NOT coalesce(coalesce(public.cambio_de_turno_puede_cerrar(r.employee_id), false)
       OR coalesce(r.approver_id = v_yo AND v_yo::text = r.metadata->>'targetEmployeeId' AND coalesce(r.current_level, 1) = 1
           AND (public.rango_de_empleado(v_yo) BETWEEN 1 AND 2
                OR NOT EXISTS (SELECT 1 FROM public.employees e
                                WHERE e.status = 'ACTIVO' AND e.id NOT IN (r.employee_id, v_yo)
                                  AND public.puede_aprobar_modulo(e.id, 'requests_personales'))), false), false) THEN
    RAISE EXCEPTION 'Esta solicitud no te toca decidirla.' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'PENDING' OR coalesce(r.current_level, 1) IS DISTINCT FROM p_nivel THEN
    RETURN jsonb_build_object('ok', false, 'ya_resuelta', true);
  END IF;
  RETURN public.cambio_de_turno_aplicar(p_solicitud, p_nota,
    coalesce(r.approvals, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('level', coalesce(r.current_level, 1),
      'approverId', public.auth_employee_id(), 'approverNote', coalesce(btrim(p_nota), ''), 'approvedAt', to_jsonb(now()))));
END;
$function$;

-- Desde su definición viva: ya no aprueban sin cambiar los horarios.
CREATE OR REPLACE FUNCTION public.decidir_cambio_de_turno_como_par(p_solicitud uuid, p_aprobar boolean, p_nota text DEFAULT NULL::text, p_siguiente uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_yo    uuid := public.auth_employee_id();
    r       public.approval_requests;
    v_nota  text := nullif(btrim(coalesce(p_nota, '')), '');
    v_aprob jsonb;
BEGIN
    IF v_yo IS NULL THEN
        RAISE EXCEPTION 'Sin sesión.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO r FROM public.approval_requests WHERE id = p_solicitud FOR UPDATE;
    IF NOT FOUND OR r.type <> 'SHIFT_CHANGE'
       OR r.approver_id IS DISTINCT FROM v_yo OR r.employee_id = v_yo
       OR v_yo::text IS DISTINCT FROM r.metadata->>'targetEmployeeId' THEN
        RAISE EXCEPTION 'Esta solicitud no te toca decidirla.' USING ERRCODE = '42501';
    END IF;

    IF r.status <> 'PENDING' OR coalesce(r.current_level, 1) <> 1 THEN
        RETURN json_build_object('ok', false, 'ya_resuelta', true);
    END IF;

    IF NOT coalesce(p_aprobar, false) THEN
        IF v_nota IS NULL THEN
            RAISE EXCEPTION 'Una solicitud se rechaza con motivo: escribe por qué.';
        END IF;
        UPDATE public.approval_requests
           SET status = 'REJECTED', approver_note = v_nota, updated_at = now()
         WHERE id = p_solicitud;
        RETURN json_build_object('ok', true, 'estado', 'REJECTED');
    END IF;

    v_aprob := coalesce(r.approvals, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'level', 1, 'approverId', v_yo, 'approverNote', coalesce(v_nota, ''),
        'approvedAt', to_jsonb(now())));

    IF p_siguiente IS NOT NULL THEN
        IF p_siguiente IN (r.employee_id, v_yo)
           OR NOT public.puede_aprobar_modulo(p_siguiente, 'requests_personales') THEN
            RAISE EXCEPTION 'Esa persona no puede dar la aprobación final.' USING ERRCODE = '42501';
        END IF;
        UPDATE public.approval_requests
           SET current_level = 2, approver_id = p_siguiente, approvals = v_aprob, updated_at = now()
         WHERE id = p_solicitud;
        RETURN json_build_object('ok', true, 'estado', 'NIVEL_2', 'siguiente', p_siguiente);
    END IF;

    -- Cerrarla cambia los dos horarios: eso sólo lo hace aprobar_cambio_de_turno.
    -- Aquí llega únicamente una versión anterior del portal o de la app.
    RAISE EXCEPTION 'Actualiza el portal o la app para aprobar este cambio de turno.' USING ERRCODE = 'P0001';
END;
$function$;

CREATE OR REPLACE FUNCTION public.approval_requests_candado_cliente()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_yo uuid;
BEGIN
    -- Sólo la escritura DIRECTA del navegador. Una función DEFINER corre como
    -- su dueño y una edge function como service_role: ésas validan por su
    -- cuenta y este candado no les aplica.
    IF current_user <> 'authenticated' THEN
        RETURN NEW;
    END IF;

    IF NEW.type IS DISTINCT FROM OLD.type
       OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Una solicitud no cambia de tipo ni de dueño.'
            USING ERRCODE = '42501';
    END IF;

    v_yo := public.auth_employee_id();
    IF v_yo IS NOT NULL AND v_yo = OLD.employee_id THEN
        RAISE EXCEPTION 'Tu propia solicitud no se edita: si ya no la necesitas, cancélala.'
            USING ERRCODE = '42501';
    END IF;

    -- Un cambio de turno aprobado siempre lleva los dos horarios cambiados: es el
    -- tope de la base, y lo hace aprobar_cambio_de_turno.
    IF NEW.type = 'SHIFT_CHANGE' AND NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
        RAISE EXCEPTION 'Actualiza el portal o la app para aprobar este cambio de turno.' USING ERRCODE = 'P0001';
    END IF;

    -- metadata es lo que las edge functions releen al aplicar. Desde el
    -- navegador sólo se le suma el motivo de un rechazo.
    IF NEW.metadata IS DISTINCT FROM OLD.metadata THEN
        IF NOT (OLD.status = 'PENDING' AND NEW.status = 'REJECTED'
                AND (coalesce(NEW.metadata, '{}'::jsonb) - 'rejection_reason' - 'sugerencia')
                    = (coalesce(OLD.metadata, '{}'::jsonb) - 'rejection_reason' - 'sugerencia')) THEN
            RAISE EXCEPTION 'El detalle de una solicitud no se edita después de enviarla.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

-- Una solicitud nace pendiente y en manos de la otra persona: quien la crea no
-- puede traerla ya aceptada.
CREATE OR REPLACE FUNCTION public.cambio_de_turno_nace_pendiente()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF current_user <> 'authenticated' THEN RETURN NEW; END IF;
  IF coalesce(NEW.metadata->>'targetEmployeeId', '') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
     OR (NEW.metadata->>'targetEmployeeId')::uuid = NEW.employee_id THEN
    RAISE EXCEPTION 'Elige con quién es el cambio de turno.' USING ERRCODE = 'P0001';
  END IF;
  NEW.status        := 'PENDING';
  NEW.current_level := 1;
  NEW.approvals     := '[]'::jsonb;
  NEW.approver_id   := (NEW.metadata->>'targetEmployeeId')::uuid;
  NEW.metadata      := NEW.metadata - 'sinAceptacion';
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.cambio_de_turno_nace_pendiente() FROM PUBLIC, anon, authenticated;

-- «zz»: corre después de los demás, que también eligen a quién le toca.
CREATE OR REPLACE TRIGGER trg_zz_cambio_de_turno_nace_pendiente
  BEFORE INSERT ON public.approval_requests
  FOR EACH ROW WHEN (NEW.type = 'SHIFT_CHANGE')
  EXECUTE FUNCTION public.cambio_de_turno_nace_pendiente();

REVOKE EXECUTE ON FUNCTION public.cambio_de_turno_plan(uuid), public.cambio_de_turno_aplicar(uuid, text, jsonb),
  public.cambio_de_turno_puede_cerrar(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ver_cambio_de_turno(uuid), public.aprobar_cambio_de_turno(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ver_cambio_de_turno(uuid), public.aprobar_cambio_de_turno(uuid, integer, text) TO authenticated, service_role;
