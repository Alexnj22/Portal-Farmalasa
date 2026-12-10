SET lock_timeout = '5s';

-- El vencimiento del carné DIGITAL de dependiente de farmacia, leído de la
-- ficha del Consejo (leer-carne-dependiente). `leido_el` dice cuándo se leyó
-- por última vez: el barrido mensual relee lo que tiene más de 20 días.
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS carne_dependiente_vence date,
  ADD COLUMN IF NOT EXISTS carne_dependiente_leido_el timestamptz;

COMMENT ON COLUMN public.employees.carne_dependiente_vence IS
  'Vence el carné digital de dependiente de farmacia (último día del mes de EXPIRACIÓN del PDF del Consejo). Lo escribe la ficha al escanear el QR y el barrido mensual de leer-carne-dependiente.';
COMMENT ON COLUMN public.employees.carne_dependiente_leido_el IS
  'Última lectura de la ficha del Consejo por el barrido mensual.';

-- El barrido: el día 1 de cada mes, 09:15 SV. Una dirección a la vez, con pausa.
SELECT cron.unschedule('leer-carne-dependiente-mensual')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'leer-carne-dependiente-mensual');

SELECT cron.schedule('leer-carne-dependiente-mensual', '15 15 1 * *', $cron$
  SELECT net.http_post(
    url     := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/leer-carne-dependiente',
    headers := jsonb_build_object('Content-Type','application/json',
                 'Authorization','Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='sync_invoke_secret')),
    body    := '{"accion":"barrido"}'::jsonb,
    timeout_milliseconds := 150000);
$cron$);
