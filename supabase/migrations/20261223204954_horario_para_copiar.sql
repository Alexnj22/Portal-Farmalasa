-- La copia del sábado no repite un día de fiesta (2026-12-23, usuario: «si no
-- hay horario nuevo, que use el de la semana anterior»). La usa la función
-- auto-copy-weekly-roster en vez de leer la semana tal cual.
SET lock_timeout = '5s';

-- La semana p_semana (lunes) de quien está en planilla, lista para copiarse. Un
-- día que fue asueto nacional, fiesta patronal de su sucursal o día especial se
-- cambia por el mismo día de la última semana normal, hasta 4 semanas atrás. Si
-- no hay ninguna, se queda como estaba y sale en `sin_normal`.
-- Si con los días cambiados alguien se queda sin día libre, TODA su sucursal copia
-- la última semana normal que se lo devuelve: cambiarla sólo a esa persona deja
-- horas sin nadie. Quien esa semana no tuvo horario propio ahí (nuevo, traslado,
-- apoyo, ausencia) se queda con los días cambiados y sale en `fuera`.
-- p_empleados: a quiénes se les va a copiar; NULL = todos.
CREATE OR REPLACE FUNCTION public.horario_para_copiar(p_semana date, p_empleados uuid[] DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions AS $$
DECLARE
  v_raros text[];   -- 'sucursal|fecha'; sucursal 0 = quien no tiene
  v_locales text[];
BEGIN
  IF p_semana IS NULL OR extract(isodow FROM p_semana) <> 1 THEN
    RAISE EXCEPTION 'La semana empieza en lunes, y llegó %', p_semana USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(x.k) INTO v_raros FROM (
    SELECT s.id || '|' || f.d::date AS k
      FROM generate_series((p_semana - 28)::timestamp, (p_semana + 6)::timestamp, interval '1 day') f(d)
     CROSS JOIN (SELECT id FROM branches UNION ALL SELECT 0) s
     WHERE es_feriado_nacional(f.d::date)
    UNION
    SELECT h.branch_id || '|' || h.fecha FROM sucursal_horario_especial h
     WHERE h.fecha BETWEEN p_semana - 28 AND p_semana + 6
  ) x;
  -- Las fiestas patronales por sucursal llegan con otra migración.
  IF to_regprocedure('public.asuetos_de_sucursales(date)') IS NOT NULL THEN
    SELECT array_agg(a.branch_id || '|' || f.d::date) INTO v_locales
      FROM generate_series((p_semana - 28)::timestamp, (p_semana + 6)::timestamp, interval '1 day') f(d)
     CROSS JOIN LATERAL asuetos_de_sucursales(f.d::date) a;
  END IF;
  v_raros := coalesce(v_raros, '{}') || coalesce(v_locales, '{}');

  RETURN (
    WITH raro AS (
      SELECT r.employee_id, d.dow, d.fecha, e.branch_id
        FROM employee_rosters r
        JOIN employees e ON e.id = r.employee_id
       CROSS JOIN LATERAL (SELECT g AS dow, p_semana + (g + 6) % 7 AS fecha FROM generate_series(0, 6) g) d
       WHERE r.week_start_date = p_semana AND e.status = 'ACTIVO' AND coalesce(e.tipo_ficha, 'empleado') = 'empleado'
         AND (p_empleados IS NULL OR r.employee_id = ANY (p_empleados))
         AND coalesce(sala_de_apoyo_vigente(e.id, d.fecha)::bigint, e.branch_id, 0) || '|' || d.fecha = ANY (v_raros)
    ), cambio AS (
      SELECT x.employee_id, x.dow, x.fecha, n.dia, n.de
        FROM raro x
        LEFT JOIN LATERAL (
          SELECT p.schedule_data -> x.dow::text AS dia, x.fecha - 7 * k AS de
            FROM generate_series(1, 4) k
            JOIN employee_rosters p ON p.employee_id = x.employee_id AND p.week_start_date = p_semana - 7 * k AND p.status = 'PUBLISHED'
           WHERE jsonb_typeof(p.schedule_data -> x.dow::text) = 'object'
             -- Un LIBRE lo escribe una ausencia: no es su horario normal.
             AND upper(coalesce(p.schedule_data -> x.dow::text ->> 'shiftId', p.schedule_data -> x.dow::text ->> 'shift_id', '')) <> 'LIBRE'
             AND coalesce(sala_de_apoyo_vigente(x.employee_id, x.fecha - 7 * k)::bigint, x.branch_id, 0) || '|' || (x.fecha - 7 * k) <> ALL (v_raros)
           ORDER BY k LIMIT 1) n ON true
    ), por_persona AS (
      SELECT c.employee_id,
             jsonb_object_agg(c.dow::text, c.dia) FILTER (WHERE c.de IS NOT NULL) AS dias,
             json_agg(json_build_object('dia', c.fecha, 'de', c.de) ORDER BY c.fecha) FILTER (WHERE c.de IS NOT NULL) AS cambiados,
             json_agg(c.fecha ORDER BY c.fecha) FILTER (WHERE c.de IS NULL) AS sin_normal
        FROM cambio c GROUP BY 1
    ), lista AS (
      SELECT r.employee_id, e.branch_id, r.schedule_data || coalesce(p.dias, '{}'::jsonb) AS schedule_data,
             p.cambiados, p.sin_normal
        FROM employee_rosters r JOIN employees e ON e.id = r.employee_id
        LEFT JOIN por_persona p ON p.employee_id = r.employee_id
       WHERE r.week_start_date = p_semana AND e.status = 'ACTIVO' AND coalesce(e.tipo_ficha, 'empleado') = 'empleado'
         AND (p_empleados IS NULL OR r.employee_id = ANY (p_empleados))
    ), revisada AS (
      SELECT l.*, l.cambiados IS NOT NULL AND NOT EXISTS (
               SELECT 1 FROM generate_series(0, 6) g
                WHERE NOT (turno_del_dia(l.schedule_data -> g::text,
                        (SELECT to_jsonb(s) FROM shifts s WHERE s.id::text = coalesce(l.schedule_data -> g::text ->> 'shiftId', l.schedule_data -> g::text ->> 'shift_id')))
                      ->> 'trabaja')::boolean) AS sin_descanso
        FROM lista l
    ), valida AS (
      SELECT v.employee_id, v.branch_id, v.sin_descanso, p.week_start_date AS semana, p.schedule_data
        FROM revisada v
        JOIN employee_rosters p ON p.employee_id = v.employee_id AND p.status = 'PUBLISHED'
                               AND p.week_start_date BETWEEN p_semana - 28 AND p_semana - 7
       CROSS JOIN LATERAL (
         SELECT bool_and(jsonb_typeof(p.schedule_data -> g::text) = 'object'
                  AND upper(coalesce(p.schedule_data -> g::text ->> 'shiftId', p.schedule_data -> g::text ->> 'shift_id', '')) <> 'LIBRE'
                  AND coalesce(sala_de_apoyo_vigente(v.employee_id, p.week_start_date + (g + 6) % 7)::bigint, v.branch_id) = v.branch_id
                  AND v.branch_id || '|' || (p.week_start_date + (g + 6) % 7) <> ALL (v_raros)) AS normal,
                bool_or(NOT (turno_del_dia(p.schedule_data -> g::text,
                  (SELECT to_jsonb(s) FROM shifts s WHERE s.id::text = coalesce(p.schedule_data -> g::text ->> 'shiftId', p.schedule_data -> g::text ->> 'shift_id')))
                  ->> 'trabaja')::boolean) AS descansa
           FROM generate_series(0, 6) g) d
       WHERE v.branch_id IN (SELECT x.branch_id FROM revisada x WHERE x.sin_descanso)
         AND d.normal AND d.descansa
         -- Si lo trasladaron después, ese horario era de otra sucursal.
         AND NOT EXISTS (SELECT 1 FROM employee_events ev WHERE ev.employee_id = v.employee_id AND ev.type = 'TRANSFER'
                          AND ev.date > p.week_start_date AND ev.date <= p_semana + 13)
    ), elegida AS (
      SELECT DISTINCT ON (x.branch_id) x.branch_id, x.semana
        FROM (SELECT a.branch_id, a.semana, count(*) AS resueltos FROM valida a WHERE a.sin_descanso GROUP BY 1, 2) x
       ORDER BY x.branch_id, x.resueltos DESC, x.semana DESC
    ), final AS (
      SELECT v.*, a.semana AS completa, a.schedule_data AS entera
        FROM revisada v
        LEFT JOIN elegida el ON el.branch_id = v.branch_id
        LEFT JOIN valida a ON a.employee_id = v.employee_id AND a.semana = el.semana
    )
    SELECT json_build_object(
      'personas', (SELECT coalesce(json_agg(json_build_object(
             'employee_id', f.employee_id,
             'schedule_data', coalesce(f.entera, f.schedule_data),
             'cambiados', CASE WHEN f.completa IS NULL THEN coalesce(f.cambiados, '[]'::json) ELSE '[]'::json END,
             'sin_normal', CASE WHEN f.completa IS NULL THEN coalesce(f.sin_normal, '[]'::json) ELSE '[]'::json END,
             'sin_descanso', f.sin_descanso AND f.completa IS NULL)), '[]'::json) FROM final f),
      'sucursales', (SELECT coalesce(json_agg(json_build_object('sucursal', b.name, 'semana', el.semana,
             'fuera', (SELECT coalesce(json_agg(f.employee_id), '[]'::json) FROM final f WHERE f.branch_id = el.branch_id AND f.completa IS NULL)
             ) ORDER BY b.name), '[]'::json) FROM elegida el JOIN branches b ON b.id = el.branch_id)));
END $$;

REVOKE EXECUTE ON FUNCTION public.horario_para_copiar(date, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.horario_para_copiar(date, uuid[]) TO service_role;

-- Los ratos entre la apertura y el cierre en que ningún turno publicado cubre la
-- sucursal, esa semana. Compara con el horario HABITUAL (o el del día especial):
-- `horario_de_sala` sale de los mismos turnos y nunca mostraría un hueco. El
-- almuerzo no cuenta.
CREATE OR REPLACE FUNCTION public.tramos_sin_personal(p_semana date)
RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions AS $$
BEGIN
  RETURN (
    WITH turnos AS MATERIALIZED (
      SELECT y.sucursal, y.fecha, turno_del_dia(y.dia, (SELECT to_jsonb(s) FROM shifts s WHERE s.id::text = coalesce(y.dia ->> 'shiftId', y.dia ->> 'shift_id'))) AS t
        FROM (
          SELECT coalesce(sala_de_apoyo_vigente(e.id, p_semana + (g + 6) % 7)::bigint, e.branch_id) AS sucursal,
                 p_semana + (g + 6) % 7 AS fecha, r.schedule_data -> g::text AS dia
            FROM employee_rosters r JOIN employees e ON e.id = r.employee_id AND e.status = 'ACTIVO'
           CROSS JOIN generate_series(0, 6) g
           WHERE r.week_start_date = p_semana AND r.status = 'PUBLISHED'
             AND NOT EXISTS (SELECT 1 FROM schedule_coverage c WHERE c.employee_id = e.id AND c.week_start_date = p_semana AND c.day_of_week = g)
          UNION ALL
          SELECT c.coverage_branch_id, p_semana + (c.day_of_week + 6) % 7, c.schedule_data
            FROM schedule_coverage c JOIN employees e ON e.id = c.employee_id AND e.status = 'ACTIVO'
           WHERE c.week_start_date = p_semana) y
    ), cubierto AS (
      SELECT x.sucursal, x.fecha, range_agg(int4range(x.i, CASE WHEN x.f <= x.i THEN x.f + 1440 ELSE x.f END)) AS r
        FROM (SELECT u.sucursal, u.fecha, extract(epoch FROM (u.t ->> 'inicio')::time)::int / 60 AS i, extract(epoch FROM (u.t ->> 'fin')::time)::int / 60 AS f
                FROM turnos u WHERE (u.t ->> 'trabaja')::boolean) x
       GROUP BY 1, 2
    ), abierta AS (
      SELECT b.id, b.name, d.fecha, extract(epoch FROM h.abre)::int / 60 AS a, extract(epoch FROM h.cierra)::int / 60 AS c
        FROM branches b
       CROSS JOIN LATERAL (SELECT p_semana + g AS fecha FROM generate_series(0, 6) g) d
        LEFT JOIN sucursal_horario_especial x ON x.branch_id = b.id AND x.fecha = d.fecha
       CROSS JOIN LATERAL (
         SELECT x.abre, x.cierra WHERE x.branch_id IS NOT NULL AND NOT x.cerrada
         UNION ALL
         -- Un asueto nacional abre con el horario de domingo.
         SELECT s.abre, s.cierra FROM horario_semanal_de_sala(b.id, CASE WHEN es_feriado_nacional(d.fecha) THEN p_semana + 6 ELSE d.fecha END) s
          WHERE x.branch_id IS NULL) h
       WHERE b.type IN ('FARMACIA', 'BODEGA') AND h.cierra > h.abre
    )
    SELECT coalesce(json_agg(json_build_object('sucursal', a.name, 'fecha', a.fecha,
             'desde', hora_12(make_time(lower(q) / 60, lower(q) % 60, 0)), 'hasta', hora_12(make_time(upper(q) / 60, upper(q) % 60, 0)))
             ORDER BY a.fecha, a.name, lower(q)), '[]'::json)
      FROM abierta a
      LEFT JOIN cubierto k ON k.sucursal = a.id AND k.fecha = a.fecha
     CROSS JOIN LATERAL unnest(int4multirange(int4range(a.a, a.c)) - coalesce(k.r, '{}'::int4multirange)) q);
END $$;

REVOKE EXECUTE ON FUNCTION public.tramos_sin_personal(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tramos_sin_personal(date) TO service_role;
