SET lock_timeout = '5s';

-- Al borrar una marca en Auditoría de tiempos después de las 2:00 a. m. del día
-- siguiente, las horas de ese día quedaban como estaban: pagadas y sin marca.
-- `audit_logs` no alcanza: el rechazo lo escribe el navegador, puede no llegar y
-- no guarda de qué día era la marca. Aquí lo anota la base, borre quien borre.
-- Va DESPUÉS de horas-corregidas. Un día con las horas aprobadas no se recalcula.
DO $h$
BEGIN
  IF md5(pg_get_functiondef('public.asistencia_dias_por_reconsolidar()'::regprocedure)) <> '578477e2fdff17e93e1402772b71b1e2'
     AND position('asistencia_marcas_borradas' in pg_get_functiondef('public.asistencia_dias_por_reconsolidar()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'asistencia_dias_por_reconsolidar no es la de horas-corregidas: aplicar ésa antes, o rehacer este archivo';
  END IF;
END $h$;

CREATE TABLE IF NOT EXISTS public.asistencia_marcas_borradas (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  marca_id          bigint NOT NULL,
  employee_id       uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  marca_at          timestamptz NOT NULL,
  tipo              text NOT NULL,
  -- La salida que generó el sistema: si se rechazó, no se vuelve a generar.
  salida_automatica boolean NOT NULL DEFAULT false,
  borrada_por       uuid,
  created_at        timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.asistencia_marcas_borradas IS 'Marcas borradas de attendance. La escribe sólo su disparador. Se guarda un año.';
CREATE INDEX IF NOT EXISTS asistencia_marcas_borradas_employee_idx ON public.asistencia_marcas_borradas (employee_id);
CREATE INDEX IF NOT EXISTS asistencia_marcas_borradas_marca_at_idx ON public.asistencia_marcas_borradas (marca_at);
CREATE INDEX IF NOT EXISTS asistencia_marcas_borradas_created_idx ON public.asistencia_marcas_borradas (created_at);

ALTER TABLE public.asistencia_marcas_borradas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.asistencia_marcas_borradas FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.asistencia_marcas_borradas TO authenticated;
GRANT SELECT ON public.asistencia_marcas_borradas TO service_role;
DROP POLICY IF EXISTS asistencia_marcas_borradas_select ON public.asistencia_marcas_borradas;
CREATE POLICY asistencia_marcas_borradas_select ON public.asistencia_marcas_borradas FOR SELECT TO authenticated
  USING ((SELECT auth_has_module_permission('time_audit', 'can_view'))
     AND ((SELECT auth_module_scope('time_audit')) = 'ALL'
       OR EXISTS (SELECT 1 FROM public.employees e WHERE e.id = asistencia_marcas_borradas.employee_id AND e.branch_id = (SELECT auth_employee_branch_id()))));
DROP POLICY IF EXISTS bloqueo_global ON public.asistencia_marcas_borradas;
CREATE POLICY bloqueo_global ON public.asistencia_marcas_borradas AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT auth_no_bloqueado()));

CREATE OR REPLACE FUNCTION public.asistencia_anotar_marca_borrada()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  -- Si lo que se borra es la persona, sus marcas se van con ella.
  INSERT INTO public.asistencia_marcas_borradas (marca_id, employee_id, marca_at, tipo, salida_automatica, borrada_por)
  SELECT OLD.id, OLD.employee_id, OLD.timestamp, OLD.type,
         coalesce(OLD.details->>'autoInserted', '') NOT IN ('', 'false', '0'), public.auth_employee_id()
   WHERE OLD.timestamp IS NOT NULL AND EXISTS (SELECT 1 FROM public.employees e WHERE e.id = OLD.employee_id);
  -- Retención: un año. Son pocas filas y se limpia al anotar, sin otro cron.
  DELETE FROM public.asistencia_marcas_borradas WHERE created_at < now() - interval '1 year';
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.asistencia_anotar_marca_borrada() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS asistencia_marca_borrada ON public.attendance;
CREATE TRIGGER asistencia_marca_borrada AFTER DELETE ON public.attendance
  FOR EACH ROW EXECUTE FUNCTION public.asistencia_anotar_marca_borrada();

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
    UNION ALL
    -- La marca borrada ya no está en la tabla: queda en su registro.
    SELECT b.created_at, (b.marca_at AT TIME ZONE 'America/El_Salvador')
      FROM public.asistencia_marcas_borradas b
     WHERE b.created_at > now() - interval '26 hours' AND b.marca_at > now() - interval '60 days'
  )
  SELECT DISTINCT d
    FROM h CROSS JOIN LATERAL (
      SELECT h.l::date d
      -- Antes de las 8:00 a. m. puede ser la salida del turno de la noche anterior.
      UNION ALL SELECT h.l::date - 1 WHERE h.l::time < '08:00') z
   WHERE h.tocada >= ((z.d + 1)::timestamp + time '02:00') AT TIME ZONE 'America/El_Salvador'
   ORDER BY d;
$function$;
