SET lock_timeout = '5s';

-- Traslados: lo que lleva 2 h sin aprobar le avisa al jefe de sucursal
-- (decisión del usuario, 2026-12-10, vía Integración).
--
-- Lo medido en 30 días: 1,173 solicitudes, mediana 19 min, pero 34% esperó
-- más de 4 h (La Popular 27 h de mediana). El 96% tenía existencia en la
-- sucursal que envía: la espera es de quien tiene que aprobar, no del producto.
--
-- Qué sucursal tiene que actuar:
--   · INVENTORY_TRANSFER_REQUEST → la que envía (`origen_branch_id`).
--   · INVENTORY_TRANSFER_PUSH    → la que recibe (`branch_id`).
-- A quién: Jefe/a y Subjefe/a de Sala de esa sucursal (con su apoyo vigente,
-- como `avisar_diferencias_pendientes_a_jefes`). Si la sucursal no tiene jefe
-- (Bodega), al Supervisor/a de Ventas.
--
-- El horario: las 2 h cuentan sólo con la sucursal ABIERTA, según su
-- `weekly_hours` (`sala_abierta_ahora`). El reloj arranca en lo más tarde
-- entre la hora del pedido y la apertura de hoy: lo pedido anoche avisa a las
-- 2 h de abrir, no al abrir. Cerrada, no avisa. Y nunca fuera de 07:00–21:59.
--
-- Fuera: los sobrantes (su propio circuito) y lo de más de 7 días.
-- Una sola vez por solicitud (`avisos_emitidos`, clave TRASLADO_2H:<id>), y el
-- rastro queda en `escalon_aviso = 'JEFATURA_2H'` del metadata.
-- No acepta nada: se sigue aprobando como hoy.

CREATE OR REPLACE FUNCTION public.avisar_traslados_sin_aprobar_2h()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c_tz     constant text := 'America/El_Salvador';
  v_local  timestamp := now() AT TIME ZONE c_tz;
  v_s      record;
  v_dest   uuid[];
  v_n      integer;
  v_total  integer := 0;
  v_titulo text;
  v_cuerpo text;
BEGIN
  IF v_local::time < time '07:00' OR v_local::time >= time '22:00' THEN
    RETURN 0;
  END IF;

  FOR v_s IN
    WITH pend AS (
      SELECT ar.id, ar.type, ar.created_at,
             CASE WHEN ar.type = 'INVENTORY_TRANSFER_PUSH'
                  THEN nullif(ar.metadata->>'branch_id', '')::integer
                  ELSE nullif(ar.metadata->>'origen_branch_id', '')::integer END AS actua,
             CASE WHEN ar.type = 'INVENTORY_TRANSFER_PUSH'
                  THEN coalesce(nullif(ar.metadata->>'origen_branch_name', ''), 'otra sucursal')
                  ELSE coalesce(nullif(ar.metadata->>'branch_name', ''), 'otra sucursal') END AS otra
        FROM public.approval_requests ar
       WHERE ar.type IN ('INVENTORY_TRANSFER_REQUEST', 'INVENTORY_TRANSFER_PUSH')
         AND ar.status = 'PENDING'
         AND ar.created_at <= now() - interval '2 hours'
         -- lo de más de 7 días ya no es una espera, es otra conversación
         AND ar.created_at >= now() - interval '7 days'
         -- un sobrante tiene su propio circuito de confirmación
         AND NOT (ar.metadata ? 'sobrante_de')
         AND NOT EXISTS (SELECT 1 FROM public.avisos_emitidos a
                          WHERE a.clave = 'TRASLADO_2H:' || ar.id::text)
    ), listos AS (
      SELECT p.*, b.name AS sucursal
        FROM pend p
        JOIN public.branches b ON b.id = p.actua
       WHERE public.sala_abierta_ahora(p.actua)
         -- el reloj corre desde la apertura de hoy si se pidió antes
         AND now() - greatest(
               p.created_at,
               coalesce((v_local::date + public.hora_del_horario(
                          b.weekly_hours -> extract(dow FROM v_local)::integer::text ->> 'start'))
                         AT TIME ZONE c_tz, p.created_at)
             ) >= interval '2 hours'
    )
    SELECT actua, sucursal,
           count(*)                                AS cuantos,
           count(*) FILTER (WHERE type = 'INVENTORY_TRANSFER_PUSH') AS envios,
           min(otra)                               AS una_otra,
           count(DISTINCT otra)                    AS n_otras,
           to_jsonb(array_agg(id ORDER BY created_at)::text[]) AS ids,
           min(created_at)                         AS desde
      FROM listos
     GROUP BY actua, sucursal
  LOOP
    SELECT array_agg(e.id) INTO v_dest
      FROM public.employees e
      JOIN public.roles r ON r.id = coalesce(public.cargo_de_apoyo_vigente(e.id), e.role_id)
     WHERE e.status = 'ACTIVO'
       AND coalesce(public.sala_de_apoyo_vigente(e.id)::bigint, e.branch_id::bigint) = v_s.actua
       AND r.name IN ('Jefe/a de Sala', 'Subjefe/a de Sala');

    IF coalesce(array_length(v_dest, 1), 0) = 0 THEN
      SELECT array_agg(e.id) INTO v_dest
        FROM public.employees e JOIN public.roles r ON r.id = e.role_id
       WHERE e.status = 'ACTIVO' AND r.name = 'Supervisor/a de Ventas';
    END IF;
    CONTINUE WHEN coalesce(array_length(v_dest, 1), 0) = 0;

    v_titulo := v_s.sucursal || ': '
             || CASE WHEN v_s.cuantos = 1 THEN 'un traslado lleva más de 2 horas sin aprobar'
                     ELSE v_s.cuantos || ' traslados llevan más de 2 horas sin aprobar' END;
    v_cuerpo := CASE WHEN v_s.n_otras = 1 THEN v_s.una_otra || ' espera'
                     ELSE v_s.una_otra || ' y ' || (v_s.n_otras - 1)
                          || CASE WHEN v_s.n_otras = 2 THEN ' sucursal más esperan' ELSE ' sucursales más esperan' END END
             || CASE WHEN v_s.envios = v_s.cuantos
                     THEN CASE WHEN v_s.cuantos = 1 THEN ' que acepten su envío.' ELSE ' que acepten sus envíos.' END
                     ELSE CASE WHEN v_s.cuantos = 1 THEN ' que aprueben su traslado.' ELSE ' que aprueben sus traslados.' END END
             || ' Revísalo en Traslados.';

    v_n := public.notify_employees(
             v_dest, 'TRASLADO_SIN_APROBAR', v_titulo, v_cuerpo, '/traslados',
             jsonb_build_object('request_ids', v_s.ids,
                                'branch_id',   v_s.actua,
                                'sucursal',    v_s.sucursal,
                                'desde',       v_s.desde),
             true, v_s.actua);

    INSERT INTO public.avisos_emitidos (clave, recipient_id)
    SELECT 'TRASLADO_2H:' || t, NULL::uuid
      FROM jsonb_array_elements_text(v_s.ids) t
    ON CONFLICT DO NOTHING;

    UPDATE public.approval_requests ar
       SET metadata = ar.metadata || jsonb_build_object('escalon_aviso', 'JEFATURA_2H',
                                                        'aviso_2h_at',   now())
     WHERE ar.id::text IN (SELECT jsonb_array_elements_text(v_s.ids))
       AND ar.status = 'PENDING';

    v_total := v_total + coalesce(v_n, array_length(v_dest, 1));
  END LOOP;

  RETURN v_total;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.avisar_traslados_sin_aprobar_2h() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.avisar_traslados_sin_aprobar_2h() TO service_role;

-- Cada 10 min de 07:00 a 21:59 SV (13–03 UTC). Un SELECT de las PENDING de
-- traslado (casi siempre cero o pocas). Sólo la base propia.
DO $c$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'avisar-traslados-sin-aprobar-2h') THEN
    PERFORM cron.unschedule('avisar-traslados-sin-aprobar-2h');
  END IF;
  PERFORM cron.schedule('avisar-traslados-sin-aprobar-2h', '3-59/10 13-23,0-3 * * *',
                        'SELECT public.avisar_traslados_sin_aprobar_2h();');
END
$c$;
