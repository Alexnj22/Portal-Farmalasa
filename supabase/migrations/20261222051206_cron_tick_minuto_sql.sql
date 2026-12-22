-- Memoria (4), v2 tras Revisión: tick-minuto se queda SÓLO para encolar HTTP;
-- los trabajos de SQL corto de cada minuto pasan a UN trabajo propio,
-- tick-minuto-sql. −4 backends de pg_cron por minuto, y el minuto 7 menos cargado.
-- cron_tick_minuto no se toca. `errores-avisar-pendientes` queda fuera a
-- propósito: está apagada, y una fila apagada en esta lista SÍ correría.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.cron_tick_minuto_sql()
 RETURNS json
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  -- Trabajos de SQL CORTO (medidos: 0.1–0.2 s de promedio) que antes eran un
  -- backend de pg_cron cada uno, cada minuto (2026-12-21: la base se quedó sin
  -- memoria y pg_cron no pudo abrir los suyos). Separado de tick-minuto a
  -- propósito: aquel sólo encola HTTP y no puede esperar a un SQL lento, ni
  -- perder sus encolados si éste se cancela.
  --
  -- El orden es el de ejecución y es deliberado: lo que la sala nota primero.
  -- Agregar uno: SQL corto (medido), sin CALL ni COMMIT, sumarlo acá, apagar su
  -- fila y marcarlo `via: 'tick-minuto-sql'` en el manifiesto de gate:eficiencia.
  c_trabajos CONSTANT text[] := ARRAY[
    'impresion-mantener-1min', 'ensayo-cobro-caja', 'chat-vigilar-espera-1min',
    'bitacora-dispensaciones-1min', 'facturas-descuadradas-al-momento'];
  v_t timestamptz := now();
  r record;
  v_res jsonb := '{}'::jsonb;
  v_coincide boolean;
BEGIN
  -- Misma falla segura que tick-minuto: en el entorno de pruebas no despacha.
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets
                  WHERE name = 'admin_invoke_secret'
                    AND coalesce(length(decrypted_secret), 0) > 20) THEN
    RETURN json_build_object('sin_llave', true);
  END IF;

  PERFORM set_config('lock_timeout', '5s', true);

  FOR r IN
    SELECT t.nombre, j.schedule, j.command, j.active
      FROM unnest(c_trabajos) WITH ORDINALITY AS t(nombre, orden)
      LEFT JOIN cron.job j ON j.jobname = t.nombre
     ORDER BY t.orden
  LOOP
    IF r.command IS NULL THEN
      v_res := v_res || jsonb_build_object(r.nombre, 'no_existe');
      CONTINUE;
    END IF;
    IF r.active THEN
      v_res := v_res || jsonb_build_object(r.nombre, 'corre_aparte');
      CONTINUE;
    END IF;
    v_coincide := public.cron_horario_coincide(r.schedule, v_t);
    IF v_coincide IS NULL THEN
      v_res := v_res || jsonb_build_object(r.nombre, 'horario_no_entendido');
      BEGIN
        PERFORM public._errores_anotar('funcion', NULL, NULL, 'cron:' || r.nombre, 'horario',
                                     'tick-minuto-sql no entiende el horario ' || r.schedule, '{}'::jsonb);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'tick-minuto-sql: no se anotó la falla de %: %', r.nombre, SQLERRM;
      END;
      CONTINUE;
    END IF;
    IF NOT v_coincide THEN
      v_res := v_res || jsonb_build_object(r.nombre, 'fuera_de_horario');
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE r.command;
      v_res := v_res || jsonb_build_object(r.nombre, 'ok');
    EXCEPTION
      WHEN query_canceled THEN
        -- `WHEN OTHERS` no atrapa la cancelación (57014). Se para AQUÍ: lo que ya
        -- corrió en este minuto se queda, y lo que falta corre el minuto que viene.
        v_res := v_res || jsonb_build_object(r.nombre, 'cancelado');
        BEGIN
          PERFORM public._errores_anotar('funcion', NULL, NULL, 'cron:' || r.nombre, 'tick-minuto-sql',
                                       'Cancelado por tiempo: ' || left(SQLERRM, 200), '{}'::jsonb);
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'tick-minuto-sql: no se anotó la falla de %: %', r.nombre, SQLERRM;
        END;
        EXIT;
      WHEN OTHERS THEN
        -- Se deshace SÓLO este trabajo; la falla queda medible en errores_portal
        -- (una fila por huella y minuto) y le llega al usuario.
        v_res := v_res || jsonb_build_object(r.nombre, 'error: ' || left(SQLERRM, 200));
        BEGIN
          PERFORM public._errores_anotar('funcion', NULL, NULL, 'cron:' || r.nombre, 'tick-minuto-sql',
                                       left(SQLERRM, 500), jsonb_build_object('sqlstate', SQLSTATE));
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'tick-minuto-sql: no se anotó la falla de %: %', r.nombre, SQLERRM;
        END;
    END;
  END LOOP;
  RETURN v_res::json;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.cron_tick_minuto_sql() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cron_tick_minuto_sql() TO service_role;

-- El trabajo nuevo (sólo si no existe) y los cinco que absorbe, APAGADOS (no se
-- borran: el tick lee de su fila el horario y el comando).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tick-minuto-sql') THEN
    PERFORM cron.schedule('tick-minuto-sql', '* * * * *', 'SELECT public.cron_tick_minuto_sql()');
  END IF;
END $$;
SELECT cron.alter_job(jobid, active := false) FROM cron.job
 WHERE jobname IN ('impresion-mantener-1min', 'ensayo-cobro-caja', 'chat-vigilar-espera-1min',
                   'bitacora-dispensaciones-1min', 'facturas-descuadradas-al-momento')
   AND active;

-- El minuto 7 de cada hora arrancaba 16 trabajos a la vez. Los de una vez por
-- hora que no dependen del minuto exacto se corren unos minutos (sólo si existen).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('avisar-incidentes-datos',          '9 * * * *'),
      ('promocion-control-hora',           '11 * * * *'),
      ('refresh-product-sales-monthly-agg','13 12-23,0-5 * * *'),
      ('soltar-capturas-abandonadas',      '19 * * * *')) v(nombre, horario)
  LOOP
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = r.nombre) THEN
      PERFORM cron.alter_job((SELECT jobid FROM cron.job WHERE jobname = r.nombre), schedule := r.horario);
    ELSE
      RAISE NOTICE 'sin %: se salta', r.nombre;
    END IF;
  END LOOP;
END $$;
