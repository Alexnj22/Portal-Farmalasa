SET lock_timeout = '5s';

-- El horario de apertura sale de los turnos publicados (2026-12-23, usuario:
-- «el horario de apertura tómalo del horario de los empleados»). Paso 2 de
-- 20261223143640. Orden: día especial > turnos publicados > feriado (horario de
-- domingo) > horario habitual. Todo lo que pregunta el horario ya pasa por
-- `horario_de_sala`, así que sólo cambia ella.
DO $g$
DECLARE c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('public.horario_de_sala(bigint,date)', '3a9fcded6aae429b00994a129393035c'),
    ('public.horario_de_farmacias(date,integer)', '7000bf61ca3327065262b66df1b8c9cf')
  ) t(fn, m) LOOP
    IF md5(pg_get_functiondef(c.fn::regprocedure)) <> c.m THEN RAISE EXCEPTION '% cambió desde que se escribió esto', c.fn; END IF;
  END LOOP;
END $g$;

-- Primera entrada y última salida de quienes trabajan ese día EN esa sucursal.
-- No contesta si falta publicar a alguien (con media sucursal publicada saldría
-- un horario corto), si nadie trabaja, o si un turno cruza la medianoche.
-- Quién está dónde: cobertura del día > apoyo vigente > su sucursal.
CREATE FUNCTION public.horario_por_turnos(p_branch bigint, p_fecha date)
RETURNS TABLE (abre time, cierra time, hay_ausencia boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_semana date := date_trunc('week', p_fecha::timestamp)::date;
  v_dow    int  := extract(dow FROM p_fecha)::int;
BEGIN
  IF EXISTS (
    SELECT 1 FROM employees e
     WHERE e.branch_id = p_branch AND e.status = 'ACTIVO' AND coalesce(e.tipo_ficha, 'empleado') = 'empleado'
       AND NOT EXISTS (SELECT 1 FROM employee_rosters r
                        WHERE r.employee_id = e.id AND r.week_start_date = v_semana AND r.status = 'PUBLISHED')
       -- A quien está de vacaciones o incapacitado la copia semanal no le arma horario.
       AND NOT EXISTS (SELECT 1 FROM employee_events ev
                        WHERE ev.employee_id = e.id AND ev.type IN ('VACATION', 'DISABILITY') AND ev.date <= p_fecha
                          AND coalesce(ev.metadata->>'endDate', ev.date::text) >= p_fecha::text)
  ) THEN RETURN; END IF;

  RETURN QUERY
  WITH gente AS (
    SELECT e.id FROM employees e
     WHERE e.branch_id = p_branch AND e.status = 'ACTIVO' AND coalesce(e.tipo_ficha, 'empleado') = 'empleado'
    UNION
    SELECT e.id FROM employee_events ev JOIN employees e ON e.id = ev.employee_id
     WHERE ev.type = 'SUPPORT' AND ev.metadata->>'targetBranchId' = p_branch::text
       AND e.status = 'ACTIVO' AND coalesce(e.tipo_ficha, 'empleado') = 'empleado'
  ), dias AS (
    SELECT r.schedule_data -> v_dow::text AS dia
      FROM gente g JOIN employees e ON e.id = g.id
      JOIN employee_rosters r ON r.employee_id = g.id AND r.week_start_date = v_semana AND r.status = 'PUBLISHED'
     -- Casi nadie tiene apoyos: preguntarlo sólo por quien sí ahorra casi todo el tiempo.
     WHERE coalesce(CASE WHEN EXISTS (SELECT 1 FROM employee_events ev WHERE ev.employee_id = g.id AND ev.type = 'SUPPORT')
                         THEN sala_de_apoyo_vigente(g.id, p_fecha) END::bigint, e.branch_id) = p_branch
       AND NOT EXISTS (SELECT 1 FROM schedule_coverage c
                        WHERE c.employee_id = g.id AND c.week_start_date = v_semana AND c.day_of_week = v_dow)
    UNION ALL
    SELECT c.schedule_data FROM schedule_coverage c JOIN employees e ON e.id = c.employee_id AND e.status = 'ACTIVO'
     WHERE c.coverage_branch_id = p_branch AND c.week_start_date = v_semana AND c.day_of_week = v_dow
  ), t AS MATERIALIZED (  -- sin esto el turno se resuelve una vez por cada columna que lo lee
    SELECT coalesce(d.dia->>'shiftId', d.dia->>'shift_id') AS turno,
           turno_del_dia(d.dia, (SELECT to_jsonb(s) FROM shifts s
                                  WHERE s.id::text = coalesce(d.dia->>'shiftId', d.dia->>'shift_id'))) AS x
      FROM dias d
  )
  SELECT min((t.x->>'inicio')::time) FILTER (WHERE (t.x->>'trabaja')::boolean),
         max((t.x->>'fin')::time)    FILTER (WHERE (t.x->>'trabaja')::boolean),
         coalesce(bool_or(upper(t.turno) = 'LIBRE'), false)
    FROM t
  HAVING bool_or((t.x->>'trabaja')::boolean) AND NOT coalesce(bool_or((t.x->>'cruza')::boolean), false);
END $$;

CREATE OR REPLACE FUNCTION public.horario_de_sala(p_branch bigint, p_fecha date)
 RETURNS TABLE(abre time without time zone, cierra time without time zone, origen text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  e public.sucursal_horario_especial;
  v_dia jsonb;
  v_feriado boolean;
  v_a text; v_c text;
  t record;
  s record;
  v_vale boolean;
BEGIN
  SELECT * INTO e FROM public.sucursal_horario_especial x WHERE x.branch_id = p_branch AND x.fecha = p_fecha;
  IF FOUND THEN
    IF e.cerrada THEN RETURN; END IF;
    abre := e.abre; cierra := e.cierra; origen := 'especial'; RETURN NEXT; RETURN;
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.holidays h
                  WHERE h.municipality IS NULL
                    AND (h.holiday_date = p_fecha
                         OR (h.is_recurring AND extract(month FROM h.holiday_date) = extract(month FROM p_fecha)
                                            AND extract(day FROM h.holiday_date) = extract(day FROM p_fecha))))
    INTO v_feriado;

  -- Los turnos publicados. Bodega y Administración no venden: su horario habitual.
  IF EXISTS (SELECT 1 FROM public.branches b WHERE b.id = p_branch AND b.type = 'FARMACIA') THEN
    SELECT * INTO t FROM public.horario_por_turnos(p_branch, p_fecha);
    IF FOUND THEN
      SELECT * INTO s FROM public.horario_semanal_de_sala(p_branch, p_fecha);
      IF t.abre IS NOT DISTINCT FROM s.abre AND t.cierra IS NOT DISTINCT FROM s.cierra THEN
        -- Un feriado con turnos de día normal es la copia automática del sábado,
        -- que nadie ha tocado: sigue el horario de domingo.
        v_vale := NOT v_feriado;
      ELSE
        v_vale := NOT (t.hay_ausencia AND coalesce(t.abre > s.abre OR t.cierra < s.cierra, false));
        -- La copia automática repite la semana entera: las horas de un feriado o
        -- de un día especial llegan igualitas a la semana siguiente.
        IF v_vale AND NOT v_feriado THEN
          v_vale := NOT EXISTS (
            SELECT 1 FROM generate_series(1, 4) k
             WHERE EXISTS (SELECT 1 FROM public.sucursal_horario_especial x
                            WHERE x.branch_id = p_branch AND x.fecha = p_fecha - 7 * k AND x.abre = t.abre AND x.cierra = t.cierra)
                OR (public.es_feriado_nacional(p_fecha - 7 * k)
                    AND EXISTS (SELECT 1 FROM public.horario_por_turnos(p_branch, p_fecha - 7 * k) h
                                 WHERE h.abre = t.abre AND h.cierra = t.cierra)));
        END IF;
      END IF;
      IF v_vale THEN abre := t.abre; cierra := t.cierra; origen := 'turnos'; RETURN NEXT; RETURN; END IF;
    END IF;
  END IF;

  SELECT b.weekly_hours -> (CASE WHEN v_feriado THEN 0 ELSE extract(dow FROM p_fecha)::int END)::text
    INTO v_dia FROM public.branches b WHERE b.id = p_branch;
  IF v_dia IS NULL OR coalesce((v_dia ->> 'isOpen')::boolean, false) IS FALSE THEN RETURN; END IF;
  v_a := substring(v_dia ->> 'start' FROM '^\s*([0-9]{1,2}:[0-9]{2})');
  v_c := substring(v_dia ->> 'end' FROM '^\s*([0-9]{1,2}:[0-9]{2})');
  IF v_a IS NULL OR v_c IS NULL THEN RETURN; END IF;
  abre := v_a::time; cierra := v_c::time;
  origen := CASE WHEN v_feriado THEN 'feriado' ELSE 'semanal' END;
  RETURN NEXT;
END;
$function$;

-- La misma lista de antes, con de dónde sale cada día. Ahora también la leen las
-- pantallas de Sucursales: los próximos siete días en una sola consulta.
CREATE OR REPLACE FUNCTION public.horario_de_farmacias(p_desde date, p_dias integer DEFAULT 7)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  RETURN (SELECT coalesce(json_agg(json_build_object('branch_id', b.id, 'fecha', f.d::date, 'dia', extract(dow FROM f.d)::int,
            'abre', to_char(h.abre, 'HH24:MI'), 'cierra', to_char(h.cierra, 'HH24:MI'), 'origen', h.origen) ORDER BY b.id, f.d), '[]'::json)
    FROM branches b CROSS JOIN generate_series(p_desde::timestamp, p_desde::timestamp + (least(greatest(p_dias, 1), 14) - 1) * interval '1 day', interval '1 day') f(d)
    LEFT JOIN LATERAL (SELECT x.* FROM horario_de_sala(b.id, f.d::date) x WHERE x.cierra > x.abre) h ON true
   WHERE b.type = 'FARMACIA');
END $function$;

REVOKE EXECUTE ON FUNCTION public.horario_por_turnos(bigint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.horario_por_turnos(bigint, date) TO service_role;
REVOKE EXECUTE ON FUNCTION public.horario_de_farmacias(date, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.horario_de_farmacias(date, integer) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
