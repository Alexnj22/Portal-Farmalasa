SET lock_timeout = '5s';

-- El freno de intentos de la app Android (20261218015209) no frenaba:
-- tomaba el PRIMER elemento de `x-forwarded-for`, que escribe quien llama, así
-- que con un valor distinto en cada pedido nunca llegaba a 20 (revisión,
-- 2026-12-18). Ahora:
--   · la IP sale de `cf-connecting-ip`, que pone el borde y el cliente no
--     puede fijar; si falta, el ÚLTIMO elemento de `x-forwarded-for` (el que
--     agregó el último proxy, no el que mandó el cliente);
--   · sin IP no se deja pasar: todos los pedidos sin IP comparten el balde
--     'sin-ip' y se frenan juntos;
--   · la tabla tiene policy explícita de sólo-servidor (regla 1);
--   · las filas viejas se purgan todas por fecha cada día, no sólo las de la
--     IP que vuelve.
-- Lo que la pantalla deja hacer no cambia (decisión del usuario sobre el
-- registro, «no, dejalo asi»).
CREATE OR REPLACE FUNCTION public.app_android_frenar()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_h   json;
  v_ip  text;
  v_xff text[];
  v_n   integer;
BEGIN
  BEGIN
    v_h := nullif(current_setting('request.headers', true), '')::json;
  EXCEPTION WHEN others THEN
    v_h := NULL;
  END;
  v_ip := nullif(btrim(v_h->>'cf-connecting-ip'), '');
  IF v_ip IS NULL THEN
    v_xff := string_to_array(coalesce(v_h->>'x-forwarded-for', ''), ',');
    v_ip := nullif(btrim(v_xff[array_length(v_xff, 1)]), '');
  END IF;
  v_ip := left(coalesce(v_ip, 'sin-ip'), 64);

  SELECT count(*) INTO v_n FROM public.app_android_intentos
   WHERE ip = v_ip AND created_at > now() - interval '15 minutes';
  IF v_n >= 20 THEN
    RAISE EXCEPTION 'DEMASIADOS_INTENTOS: espera unos minutos e intenta de nuevo.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.app_android_intentos (ip) VALUES (v_ip);
END $function$;

DROP POLICY IF EXISTS app_android_intentos_nadie ON public.app_android_intentos;
CREATE POLICY app_android_intentos_nadie ON public.app_android_intentos
  FOR SELECT TO authenticated USING (false);

CREATE INDEX IF NOT EXISTS app_android_intentos_created_at_idx ON public.app_android_intentos (created_at);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purgar-app-android-intentos') THEN
    PERFORM cron.unschedule('purgar-app-android-intentos');
  END IF;
  PERFORM cron.schedule('purgar-app-android-intentos', '17 9 * * *',
    $c$DELETE FROM public.app_android_intentos WHERE created_at < now() - interval '1 day'$c$);
END $$;
