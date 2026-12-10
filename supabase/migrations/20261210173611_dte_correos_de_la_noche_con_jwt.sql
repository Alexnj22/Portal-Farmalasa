SET lock_timeout = '5s';
-- `dte-para-cliente` va con JWT (la llama el navegador). El cron entra al
-- gateway con la llave anon —es un JWT— y lo que autoriza es el secreto del
-- circuito fiscal en `x-programados`, comparado dentro de la función (patrón de
-- `cierre-automatico-caja` → `hacer-corte-caja`).
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'fiscal_invoke_secret')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'anon_key') THEN
    RAISE NOTICE 'sin secretos: no se agenda dte-correos-de-la-noche';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dte-correos-de-la-noche') THEN
    PERFORM cron.unschedule('dte-correos-de-la-noche');
  END IF;
  PERFORM cron.schedule('dte-correos-de-la-noche', '5-55/10 13-23 * * *', $job$
    SELECT net.http_post(
      url := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/dte-para-cliente',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'anon_key'),
        'x-programados', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'fiscal_invoke_secret')),
      body := jsonb_build_object('accion', 'programados'),
      timeout_milliseconds := 240000
    );
  $job$);
END $c$;
