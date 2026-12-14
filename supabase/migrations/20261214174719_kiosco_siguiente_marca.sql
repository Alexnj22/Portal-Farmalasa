SET lock_timeout = '5s';
-- Qué marca toca la decide el SERVIDOR (decisión del usuario, 2026-12-14).
-- Las reglas son las de `resolveAttendanceFlow` (src/utils/timeClock.helpers.js),
-- que queda SÓLO para la cola sin red. El turno sale de turno_del_dia con la
-- cobertura de esta sucursal antes que el horario propio. Devuelve TODAS las
-- marcas permitidas en `opciones` y la sugerida en `tipo`: adivinar entre
-- almuerzo y salida por la hora falla, la persona elige.
-- `puede_omitir`: «Seguir sin código» sólo si no hay jefe ni subjefe de
-- sucursal (cargos 19 y 20) en turno AQUÍ: un tramo abierto hoy marcado en un
-- equipo de esta sucursal. En su almuerzo no está.
-- kiosco_marcar compara p_tipo contra `opciones` bajo el interruptor
-- 'kiosco_tipo_del_servidor' (nace en 'observar': registra, no frena).

INSERT INTO public.security_config (key, estado, nota) VALUES
  ('kiosco_tipo_del_servidor', 'observar', 'La marca recibida tiene que ser una de las que permite kiosco_siguiente_marca. Pasa a exigir con la pantalla 3.0 (1-ene).')
ON CONFLICT (key) DO NOTHING;

-- Lo que impide marcar a una persona en esta sucursal. NULL = nada.
CREATE OR REPLACE FUNCTION public.kiosco_impedimento(p_employee_id uuid, p_branch bigint, p_hoy date)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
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
     WHERE x.employee_id = p_employee_id AND x.type = 'SUSPENSION' AND x.date <= p_hoy
       AND coalesce(nullif(x.metadata->>'endDate','')::date, x.date) >= p_hoy
     ORDER BY x.date DESC LIMIT 1;
    RETURN jsonb_build_object('motivo', 'SUSPENDIDO', 'hasta', v_hasta);
  END IF;
  SELECT ev.type INTO v_evento
    FROM public.employee_events ev
   WHERE ev.employee_id = p_employee_id
     AND ev.type IN ('VACATION','DISABILITY','PERMIT','SUSPENSION')
     AND ev.date <= p_hoy
     AND coalesce(ev.metadata->>'endDate', ev.date::text) >= p_hoy::text
     AND NOT EXISTS (SELECT 1 FROM public.employee_events recall
                      WHERE recall.employee_id = p_employee_id
                        AND recall.type = 'VACATION_RECALL' AND recall.date = p_hoy)
   ORDER BY ev.date DESC LIMIT 1;
  IF v_evento IS NOT NULL THEN
    RETURN jsonb_build_object('motivo', 'EVENTO_ACTIVO', 'evento', v_evento);
  END IF;
  RETURN NULL;
END $f$;
REVOKE EXECUTE ON FUNCTION public.kiosco_impedimento(uuid, bigint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosco_impedimento(uuid, bigint, date) TO service_role;

-- El corazón: qué marcas permite el momento. Sin token: la llaman funciones
-- que ya lo validaron.
CREATE OR REPLACE FUNCTION public.kiosco_opciones_de_marca(p_employee_id uuid, p_branch bigint, p_momento timestamptz DEFAULT now())
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE
  -- Mismas constantes que timeClock.helpers.js y kiosco_marcar.
  c_temprano    CONSTANT int := 30;   -- entrada antes de esto pide autorización
  c_tolerancia  CONSTANT int := 5;    -- salida antes del fin = anticipada
  c_tarde       CONSTANT int := 15;   -- salida después del fin = tarde
  v_local   timestamp := p_momento AT TIME ZONE 'America/El_Salvador';
  v_hoy     date := (p_momento AT TIME ZONE 'America/El_Salvador')::date;
  v_desde   timestamptz := v_hoy::timestamp AT TIME ZONE 'America/El_Salvador';
  v_dow     int := extract(dow FROM v_local)::int;
  v_dia     jsonb;
  v_turno   jsonb;
  v_juzga   boolean;
  v_ult     record;
  v_marcas  text[];
  v_ops     jsonb := '[]'::jsonb;
  v_min     int;
  v_lact    text[] := ARRAY[]::text[];
  v_sug     text;
  v_mejor   numeric;
  v_dist    numeric;
  o         jsonb;
  v_omitir  boolean;
  v_imp     jsonb;
BEGIN
  v_imp := public.kiosco_impedimento(p_employee_id, p_branch, v_hoy);
  IF v_imp IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false) || v_imp;
  END IF;

  v_dia := coalesce(
    (SELECT c.schedule_data FROM public.schedule_coverage c
      WHERE c.employee_id = p_employee_id AND c.week_start_date = date_trunc('week', v_local)::date
        AND c.day_of_week = v_dow AND c.coverage_branch_id = p_branch LIMIT 1),
    (SELECT r.schedule_data -> v_dow::text FROM public.employee_rosters r
      WHERE r.employee_id = p_employee_id AND r.week_start_date = date_trunc('week', v_local)::date
        AND r.status = 'PUBLISHED' LIMIT 1));
  v_turno := public.turno_del_dia(v_dia,
    (SELECT to_jsonb(s) FROM public.shifts s
      WHERE s.id::text = coalesce(v_dia ->> 'shiftId', v_dia ->> 'shift_id')));
  -- Un turno que cruza la medianoche no se juzga por la hora.
  v_juzga := coalesce((v_turno->>'trabaja')::boolean, false) AND NOT coalesce((v_turno->>'cruza')::boolean, false);

  IF public.jsonb_es_verdadero(v_dia -> 'hasLactation') AND nullif(coalesce(v_dia->>'lactationStart', v_dia->>'lactation_start'), '') IS NOT NULL THEN
    v_lact := ARRAY[left(coalesce(v_dia->>'lactationStart', v_dia->>'lactation_start'), 5)]
           || CASE WHEN nullif(v_dia->>'lactation2Start', '') IS NOT NULL THEN ARRAY[left(v_dia->>'lactation2Start', 5)] ELSE ARRAY[]::text[] END;
  END IF;

  SELECT a.type AS tipo, a.timestamp AS momento INTO v_ult
    FROM public.attendance a
   WHERE a.employee_id = p_employee_id AND a.timestamp >= v_desde AND a.timestamp <= p_momento
   ORDER BY a.timestamp DESC, a.id DESC LIMIT 1;
  SELECT coalesce(array_agg(a.type), ARRAY[]::text[]) INTO v_marcas
    FROM public.attendance a
   WHERE a.employee_id = p_employee_id AND a.timestamp >= v_desde AND a.timestamp <= p_momento;

  IF v_ult.tipo IS NULL OR v_ult.tipo IN ('OUT', 'OUT_EXTRA') THEN
    IF v_ult.tipo IS NULL AND coalesce((v_turno->>'trabaja')::boolean, false) THEN
      v_min := CASE WHEN v_juzga THEN round(extract(epoch FROM (v_local::time - (v_turno->>'inicio')::time)) / 60)::int END;
      IF v_juzga AND v_min < -c_temprano THEN
        v_ops := v_ops || jsonb_build_object('tipo','IN','caso','ENTRADA_TEMPRANA','pide_autorizacion',true,'bandera','authorizedEarly','pide_motivo',false,'minutos',v_min);
      ELSIF v_juzga AND v_local::time > (v_turno->>'fin')::time THEN
        v_ops := v_ops || jsonb_build_object('tipo','IN','caso','ENTRADA_FUERA_DE_HORARIO','pide_autorizacion',true,'bandera','authorizedAfterShift','pide_motivo',false,'minutos',v_min);
      ELSE
        v_ops := v_ops || jsonb_build_object('tipo','IN','caso','ENTRADA','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',v_min);
      END IF;
    ELSE
      v_ops := v_ops || jsonb_build_object('tipo','IN_EXTRA','caso','TURNO_EXTRA','pide_autorizacion',true,'bandera','extraTimeAuthorized','pide_motivo',false,'minutos',null);
    END IF;
  ELSIF v_ult.tipo = 'OUT_LUNCH' THEN
    v_ops := v_ops || jsonb_build_object('tipo','IN_LUNCH','caso','REGRESO','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',null);
  ELSIF v_ult.tipo = 'OUT_LACTATION' THEN
    v_ops := v_ops || jsonb_build_object('tipo','IN_LACTATION','caso','REGRESO','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',null);
  ELSIF v_ult.tipo IN ('OUT_EARLY', 'OUT_BUSINESS') THEN
    v_ops := v_ops || jsonb_build_object('tipo','IN_RETURN','caso','REGRESO','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',null);
  ELSIF v_ult.tipo IN ('IN', 'IN_LUNCH', 'IN_LACTATION', 'IN_RETURN') THEN
    -- Tramo abierto: las pausas que faltan, la salida y la gestión externa.
    IF v_juzga AND nullif(v_turno->>'pausa_inicio', '') IS NOT NULL AND NOT ('OUT_LUNCH' = ANY (v_marcas)) THEN
      v_ops := v_ops || jsonb_build_object('tipo','OUT_LUNCH','caso','PAUSA','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',
                 round(extract(epoch FROM (v_local::time - (v_turno->>'pausa_inicio')::time)) / 60)::int);
    END IF;
    -- La lactancia que falta, mientras dure el turno.
    IF cardinality(v_lact) > (SELECT count(*) FROM unnest(v_marcas) m WHERE m = 'OUT_LACTATION')
       AND (NOT v_juzga OR v_local::time < (v_turno->>'fin')::time) THEN
      v_ops := v_ops || jsonb_build_object('tipo','OUT_LACTATION','caso','PAUSA','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',
                 round(extract(epoch FROM (v_local::time - v_lact[1 + (SELECT count(*) FROM unnest(v_marcas) m WHERE m = 'OUT_LACTATION')::int]::time)) / 60)::int);
    END IF;
    v_min := CASE WHEN v_juzga THEN round(extract(epoch FROM (v_local::time - (v_turno->>'fin')::time)) / 60)::int END;
    IF v_juzga AND v_min < -c_tolerancia THEN
      v_ops := v_ops || jsonb_build_object('tipo','OUT_EARLY','caso','SALIDA_ANTICIPADA','pide_autorizacion',true,'bandera',null,'pide_motivo',true,'minutos',v_min);
    ELSIF v_juzga AND v_min > c_tarde THEN
      v_ops := v_ops || jsonb_build_object('tipo','OUT','caso','SALIDA_TARDE','pide_autorizacion',true,'bandera','authorizedLate','pide_motivo',false,'minutos',v_min);
    ELSE
      v_ops := v_ops || jsonb_build_object('tipo','OUT','caso','SALIDA','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',v_min);
    END IF;
    v_ops := v_ops || jsonb_build_object('tipo','OUT_BUSINESS','caso','GESTION','pide_autorizacion',false,'bandera',null,'pide_motivo',true,'minutos',null);
  ELSE
    -- IN_EXTRA y cualquier otra entrada: termina el turno extra.
    v_ops := v_ops || jsonb_build_object('tipo','OUT_EXTRA','caso','FIN_TURNO_EXTRA','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',null);
  END IF;

  -- La sugerida: la más cercana a su hora (como el frente); sin hora, la primera.
  FOR o IN SELECT x FROM jsonb_array_elements(v_ops) x WHERE x->>'tipo' <> 'OUT_BUSINESS' LOOP
    v_dist := abs(coalesce((o->>'minutos')::numeric, 999999));
    IF v_mejor IS NULL OR v_dist < v_mejor THEN v_mejor := v_dist; v_sug := o->>'tipo'; END IF;
  END LOOP;

  v_omitir := NOT EXISTS (
    SELECT 1 FROM public.employees j
      JOIN LATERAL (SELECT a.type, a.details FROM public.attendance a
                     WHERE a.employee_id = j.id AND a.timestamp >= v_desde AND a.timestamp <= p_momento
                     ORDER BY a.timestamp DESC, a.id DESC LIMIT 1) u ON true
     WHERE j.status = 'ACTIVO' AND j.id <> p_employee_id
       AND (j.role_id IN (19, 20) OR j.secondary_role_id IN (19, 20))
       AND u.type IN ('IN', 'IN_LUNCH', 'IN_LACTATION', 'IN_RETURN', 'IN_EXTRA')
       AND u.details #>> '{kiosco,branch_id}' = p_branch::text);

  RETURN jsonb_build_object(
    'ok', true, 'motivo', null,
    'tipo', v_sug,
    'opciones', v_ops,
    'puede_omitir', v_omitir,
    'turno', CASE WHEN coalesce((v_turno->>'trabaja')::boolean, false)
                  THEN jsonb_build_object('inicio', v_turno->>'inicio', 'fin', v_turno->>'fin', 'pausa_inicio', v_turno->>'pausa_inicio',
                                          'pausa_minutos', v_turno->'pausa_minutos', 'lactancia', to_jsonb(v_lact), 'trabaja', true) END,
    'ultima', CASE WHEN v_ult.tipo IS NOT NULL THEN jsonb_build_object('tipo', v_ult.tipo, 'momento', v_ult.momento) END);
END $f$;
REVOKE EXECUTE ON FUNCTION public.kiosco_opciones_de_marca(uuid, bigint, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosco_opciones_de_marca(uuid, bigint, timestamptz) TO service_role;

-- La pública, para reconsultar (p. ej. después de un rechazo).
CREATE OR REPLACE FUNCTION public.kiosco_siguiente_marca(p_device_id uuid, p_device_token uuid, p_employee_id uuid)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE
  v_branch bigint := public.kiosco_sucursal(p_device_id, p_device_token);
BEGIN
  IF v_branch IS NULL THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_INVALID';
  END IF;
  RETURN public.kiosco_opciones_de_marca(p_employee_id, v_branch, now())::json;
END $f$;
REVOKE EXECUTE ON FUNCTION public.kiosco_siguiente_marca(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.kiosco_siguiente_marca(uuid, uuid, uuid) TO anon, authenticated, service_role;

-- kiosco_identificar devuelve también `siguiente`: dos vueltas, no tres.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_identificar'::regproc);
  c_viejo constant text := $q$        'metodo',      v_metodo
    );$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, c_viejo, ''))) / length(c_viejo) <> 1 THEN
    RAISE EXCEPTION 'kiosco_identificar: el trozo del RETURN final no aparece exactamente 1 vez';
  END IF;
  EXECUTE replace(v_def, c_viejo, $q$        'metodo',      v_metodo,
        'siguiente',   public.kiosco_opciones_de_marca(v_id, v_branch, now())
    );$q$);
END $$;

-- kiosco_marcar: la marca tiene que estar en las opciones; «sin código» sólo
-- si no hay jefe en turno aquí.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_marcar'::regproc);
  v_n   int;
  c1 constant text := $q$    v_hoy         date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN$q$;
  c2 constant text := $q$    -- Autorización comprobada en el SERVIDOR: las banderas las arma el
    -- navegador. Verdad de JavaScript (ausente, null, false, 0, '' = falso).
    v_pide_aut := p_tipo IN ('IN_EXTRA', 'OUT_EARLY')$q$;
  c3 constant text := $q$        ELSIF p_momento IS NOT NULL
           OR coalesce(v_detalles ->> 'pinOmitido', '') NOT IN ('', 'false', '0')$q$;
BEGIN
  FOREACH v_n IN ARRAY ARRAY[1,2,3] LOOP
    IF (length(v_def) - length(replace(v_def, (ARRAY[c1,c2,c3])[v_n], ''))) / length((ARRAY[c1,c2,c3])[v_n]) <> 1 THEN
      RAISE EXCEPTION 'kiosco_marcar: el trozo % no aparece exactamente 1 vez', v_n;
    END IF;
  END LOOP;
  v_def := replace(v_def, c1, $q$    v_hoy         date := (now() AT TIME ZONE 'America/El_Salvador')::date;
    v_opc         jsonb;
    v_op          jsonb;
BEGIN$q$);
  v_def := replace(v_def, c2, $q$    -- La marca la decide el SERVIDOR (kiosco_opciones_de_marca). La cola sin
    -- red no se compara: el estado de ese momento ya no se reconstruye.
    IF p_momento IS NULL THEN
        v_opc := public.kiosco_opciones_de_marca(p_employee_id, v_branch, now());
        IF coalesce((v_opc->>'ok')::boolean, false) THEN
            SELECT x INTO v_op FROM jsonb_array_elements(v_opc->'opciones') x
             WHERE x->>'tipo' = p_tipo LIMIT 1;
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
               OR (public.sec_exige('kiosco_tipo_del_servidor') AND coalesce((v_op->>'pide_autorizacion')::boolean, false))$q$);
  v_def := replace(v_def, c3, $q$        ELSIF p_momento IS NULL
              AND coalesce(v_detalles ->> 'pinOmitido', '') NOT IN ('', 'false', '0')
              AND NOT coalesce((v_opc->>'puede_omitir')::boolean, true)
              AND public.sec_exige('kiosco_autorizacion_servidor') THEN
            -- «Sin código» con un jefe en turno aquí: no.
            RETURN json_build_object('ok', false, 'motivo', 'SIN_AUTORIZACION');
        ELSIF p_momento IS NOT NULL
           OR coalesce(v_detalles ->> 'pinOmitido', '') NOT IN ('', 'false', '0')$q$);
  EXECUTE v_def;
END $$;
