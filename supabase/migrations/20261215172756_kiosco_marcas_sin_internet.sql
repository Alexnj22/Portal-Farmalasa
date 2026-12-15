SET lock_timeout = '5s';

-- Marcar sin internet (decisión del usuario, 2026-12-15). La cola del kiosco
-- manda cada marca con su hora real (p_momento). Cinco ajustes:
--  1) Se acepta hasta 72 h atrás (antes 24): una sucursal sin red un fin de semana.
--  2) Vacaciones/incapacidad se juzgan con la fecha DE LA MARCA, no con hoy.
--  3) Duplicado: el mismo tipo a ±3 min (antes sólo hacia atrás). La cola puede
--     llegar en desorden, y un reintento de la misma marca vuelve DUPLICADO.
--  4) Un día ya consolidado que recibe una marca tarde se vuelve a consolidar:
--     asistencia_dias_por_reconsolidar() + cron diario a las 03:00 SV.
--  5) El resumen de Talento Humano dice cuántas marcas llegaron sin internet y de quién.

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_marcar(uuid,uuid,uuid,text,jsonb,timestamptz)'::regprocedure);
  a text[] := ARRAY[
    $q$    v_hoy         date := (now() AT TIME ZONE 'America/El_Salvador')::date;$q$,
    $q$        IF p_momento < now() - interval '24 hours' THEN$q$,
    $q$       AND a.type = p_tipo
       AND a.timestamp > v_momento - interval '3 minutes'
       AND a.timestamp <= v_momento;$q$];
  b text[] := ARRAY[
    $q$    -- El día de la marca: el de hoy, o el de la marca que llega de la cola.
    v_hoy         date := (coalesce(p_momento, now()) AT TIME ZONE 'America/El_Salvador')::date;$q$,
    $q$        IF p_momento < now() - interval '72 hours' THEN$q$,
    $q$       AND a.type = p_tipo
       -- A los dos lados: la cola sin red puede llegar en desorden.
       AND a.timestamp BETWEEN v_momento - interval '3 minutes' AND v_momento + interval '3 minutes';$q$];
  i int;
BEGIN
  IF v_def LIKE '%72 hours%' THEN
    RAISE NOTICE 'kiosco_marcar: ya aplicada'; RETURN;
  END IF;
  FOR i IN 1 .. cardinality(a) LOOP
    IF (length(v_def) - length(replace(v_def, a[i], ''))) / length(a[i]) <> 1 THEN
      RAISE EXCEPTION 'kiosco_marcar: el trozo % no aparece exactamente 1 vez', i;
    END IF;
    v_def := replace(v_def, a[i], b[i]);
  END LOOP;
  EXECUTE v_def;
END $$;

-- Los días que ya se consolidaron y recibieron después una marca de la cola.
-- El cron diario consolida AYER a las 02:00 SV; una marca del día D que llega
-- después de las 02:00 del día D+1 quedó fuera.
CREATE OR REPLACE FUNCTION public.asistencia_dias_por_reconsolidar()
RETURNS SETOF date
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT DISTINCT d
    FROM public.attendance a
   CROSS JOIN LATERAL (SELECT (a.timestamp AT TIME ZONE 'America/El_Salvador')::date AS d) x
   WHERE a.created_at > now() - interval '26 hours'
     AND coalesce(a.details ->> 'recuperadoDeCola', '') NOT IN ('', 'false', '0')
     AND a.created_at >= ((x.d + 1)::timestamp + time '02:00') AT TIME ZONE 'America/El_Salvador'
   ORDER BY d;
$$;
REVOKE EXECUTE ON FUNCTION public.asistencia_dias_por_reconsolidar() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asistencia_dias_por_reconsolidar() TO service_role;

SELECT cron.schedule('reconsolidar-marcas-sin-internet', '0 9 * * *', $c$
  SELECT net.http_post(
    url     := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/consolidate-timesheets',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='cron_invoke_secret')),
    body    := jsonb_build_object('work_date', d::text)
  ) FROM public.asistencia_dias_por_reconsolidar() d;
$c$);

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.avisar_asistencia_de_ayer(boolean)'::regprocedure);
  a text[] := ARRAY[
    $q$  v_n_carne int;$q$,
    $q$  IF v_revisar + v_solas + v_ausen + v_n_mirar + v_n_carne = 0 THEN$q$,
    $q$  v_meta := jsonb_build_object('origen', 'asistencia-de-ayer', 'dia', v_ayer, 'por_revisar', v_revisar, 'con_carne', v_carne,$q$];
  b text[] := ARRAY[
    $q$  v_n_carne int;
  v_red     jsonb;
  v_n_red   int;$q$,
    $q$  -- Marcas que llegaron ayer desde la cola sin internet (2026-12-15), por persona.
  SELECT coalesce(jsonb_agg(jsonb_build_object('empleado', z.nombre, 'marcas', z.n) ORDER BY z.nombre), '[]'::jsonb),
         coalesce(sum(z.n), 0)
    INTO v_red, v_n_red
    FROM (SELECT coalesce(e.nombre_corto, e.name) AS nombre, count(*) AS n
            FROM public.attendance a JOIN public.employees e ON e.id = a.employee_id
           WHERE a.created_at >= v_desde AND a.created_at < v_hasta
             AND coalesce(a.details ->> 'recuperadoDeCola', '') NOT IN ('', 'false', '0')
           GROUP BY 1) z;

  IF v_revisar + v_solas + v_ausen + v_n_mirar + v_n_carne + v_n_red = 0 THEN$q$,
    $q$  IF v_n_red > 0 THEN
    v_titulo := v_titulo || (v_n_red || CASE WHEN v_n_red = 1 THEN ' marcada sin internet' ELSE ' marcadas sin internet' END);
    v_lineas := v_lineas || (SELECT 'Sin internet: ' || string_agg((r->>'empleado') || ' (' || (r->>'marcas') || ')', '; ') || '.'
                               FROM jsonb_array_elements(v_red) r);
  END IF;

  v_meta := jsonb_build_object('origen', 'asistencia-de-ayer', 'dia', v_ayer, 'por_revisar', v_revisar, 'con_carne', v_carne, 'sin_internet', v_red,$q$];
  i int;
BEGIN
  IF v_def LIKE '%recuperadoDeCola%' THEN
    RAISE NOTICE 'avisar_asistencia_de_ayer: ya aplicada'; RETURN;
  END IF;
  FOR i IN 1 .. cardinality(a) LOOP
    IF (length(v_def) - length(replace(v_def, a[i], ''))) / length(a[i]) <> 1 THEN
      RAISE EXCEPTION 'avisar_asistencia_de_ayer: el trozo % no aparece exactamente 1 vez', i;
    END IF;
    v_def := replace(v_def, a[i], b[i]);
  END LOOP;
  EXECUTE v_def;
END $$;
