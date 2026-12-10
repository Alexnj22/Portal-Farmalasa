SET lock_timeout = '5s';
-- Hora hábil del envío al MH (decisión del usuario, 2026-12-10): de 7:00 a. m.
-- a 6:00 p. m. El documento que el cliente pide por correo de noche queda
-- anotado aquí y sale a las 7:00 (`dte-para-cliente` accion «programados»).
ALTER TABLE public.dte_entregas_cliente
  ADD COLUMN IF NOT EXISTS programada_para timestamptz,
  ADD COLUMN IF NOT EXISTS intentos smallint NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS dte_entregas_cliente_programadas_idx
  ON public.dte_entregas_cliente (programada_para)
  WHERE enviado IS NULL AND programada_para IS NOT NULL;

-- Cada 10 minutos de 7:05 a. m. a 5:55 p. m. (hora de El Salvador). Sin el
-- secreto del circuito fiscal (el branch de pruebas no lo tiene) no se agenda.
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'fiscal_invoke_secret') THEN
    RAISE NOTICE 'sin fiscal_invoke_secret: no se agenda dte-correos-de-la-noche';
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
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'fiscal_invoke_secret')),
      body := jsonb_build_object('accion', 'programados'),
      timeout_milliseconds := 240000
    );
  $job$);
END $c$;
