SET lock_timeout = '5s';

-- Las horas de un día se calculan a las 2:00 a. m. siguientes. Esta función dice
-- qué días hay que calcular otra vez (la lee `reconsolidar-marcas-sin-internet`,
-- 3:00 a. m.) y sólo conocía las marcas que llegaron sin internet. Una marca
-- agregada o ajustada a mano en Auditoría de tiempos después de esa hora no
-- llegaba a las horas ni a la planilla. También cubre la corrección que se pide
-- desde Mi perfil (3.0). No cubre una marca BORRADA: no deja rastro en la tabla.
-- Un día con las horas ya aprobadas no cambia: el cálculo lo respeta.
DO $h$
BEGIN
  IF md5(pg_get_functiondef('public.asistencia_dias_por_reconsolidar()'::regprocedure)) <> 'ab747e7ef7a50363747252327c9d1f73'
     AND position('confirmado_at' in pg_get_functiondef('public.asistencia_dias_por_reconsolidar()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'asistencia_dias_por_reconsolidar cambió desde que se leyó: rehacer este archivo';
  END IF;
END $h$;
CREATE OR REPLACE FUNCTION public.asistencia_dias_por_reconsolidar()
 RETURNS SETOF date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH m AS (
    SELECT a.timestamp t, a.details->'correccion'->>'antes' antes,
           -- La última vez que alguien la tocó. `details` lo puede escribir la
           -- persona: una fecha mal escrita no puede tumbar el cálculo de todos.
           greatest(
             CASE WHEN coalesce(a.details->>'recuperadoDeCola', '') NOT IN ('', 'false', '0')
                    OR coalesce(a.details->>'manualAudit', '') NOT IN ('', 'false', '0') THEN a.created_at END,
             CASE WHEN pg_input_is_valid(a.details->'correccion'->>'confirmado_at', 'timestamptz') THEN (a.details->'correccion'->>'confirmado_at')::timestamptz END,
             CASE WHEN pg_input_is_valid(a.details->>'confirmedAt', 'timestamptz') THEN (a.details->>'confirmedAt')::timestamptz END) tocada
      FROM public.attendance a
     WHERE a.timestamp > now() - interval '60 days' AND a.details IS NOT NULL
  ), h AS (
    SELECT m.tocada, (x.t AT TIME ZONE 'America/El_Salvador') l
      FROM m CROSS JOIN LATERAL (SELECT m.t UNION ALL SELECT m.antes::timestamptz WHERE pg_input_is_valid(m.antes, 'timestamptz')) x(t)
     WHERE m.tocada BETWEEN now() - interval '26 hours' AND now() + interval '5 minutes'
  )
  SELECT DISTINCT d
    FROM h CROSS JOIN LATERAL (
      SELECT h.l::date d
      -- Antes de las 8:00 a. m. puede ser la salida del turno de la noche anterior.
      UNION ALL SELECT h.l::date - 1 WHERE h.l::time < '08:00') z
   WHERE h.tocada >= ((z.d + 1)::timestamp + time '02:00') AT TIME ZONE 'America/El_Salvador'
   ORDER BY d;
$function$;
