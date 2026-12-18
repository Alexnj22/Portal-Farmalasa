-- sin-lock-timeout: archivada después de aplicada (2026-12-18); sólo crea una tabla nueva y funciones, ninguna tabla caliente.
-- Limita cuántas veces una misma red puede consultar el registro de la app Android.
CREATE TABLE IF NOT EXISTS public.app_android_intentos (
  id bigserial PRIMARY KEY,
  ip text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_android_intentos_ip_fecha ON public.app_android_intentos (ip, created_at);
ALTER TABLE public.app_android_intentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_android_intentos FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.app_android_intentos_id_seq FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.app_android_frenar()
 RETURNS void
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_h  json;
  v_ip text;
  v_n  integer;
BEGIN
  BEGIN
    v_h := nullif(current_setting('request.headers', true), '')::json;
  EXCEPTION WHEN others THEN
    v_h := NULL;
  END;
  v_ip := btrim(split_part(coalesce(v_h->>'cf-connecting-ip', v_h->>'x-forwarded-for', ''), ',', 1));
  -- Sin IP conocida (llamada interna) no se frena nada.
  IF v_ip IS NULL OR v_ip = '' THEN RETURN; END IF;

  DELETE FROM public.app_android_intentos WHERE ip = v_ip AND created_at < now() - interval '1 day';

  SELECT count(*) INTO v_n FROM public.app_android_intentos
   WHERE ip = v_ip AND created_at > now() - interval '15 minutes';
  IF v_n >= 20 THEN
    RAISE EXCEPTION 'DEMASIADOS_INTENTOS: espera unos minutos e intenta de nuevo.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.app_android_intentos (ip) VALUES (v_ip);
END $function$;
REVOKE ALL ON FUNCTION public.app_android_frenar() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.app_android_acceso(p_email text)
 RETURNS text
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v text;
BEGIN
  PERFORM public.app_android_frenar();
  SELECT CASE
           WHEN bool_or(agregado_at IS NOT NULL) THEN 'lista'
           WHEN count(*) > 0 THEN 'esperando'
           ELSE 'no'
         END INTO v
    FROM public.app_pruebas_android
   WHERE lower(email) = lower(trim(coalesce(p_email, '')))
     AND length(trim(coalesce(p_email, ''))) BETWEEN 6 AND 254;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.app_android_dui(p_dui text)
 RETURNS text
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_dui text := regexp_replace(coalesce(p_dui, ''), '\D', '', 'g');
  v_emp uuid;
  v_fila record;
BEGIN
  PERFORM public.app_android_frenar();
  IF length(v_dui) <> 9 THEN RETURN 'no_empleado'; END IF;
  SELECT e.id INTO v_emp FROM public.employees e
   WHERE e.status = 'ACTIVO'
     AND regexp_replace(coalesce(e.dui, ''), '\D', '', 'g') = v_dui
   LIMIT 1;
  IF v_emp IS NULL THEN RETURN 'no_empleado'; END IF;
  SELECT agregado_at INTO v_fila FROM public.app_pruebas_android WHERE employee_id = v_emp;
  IF NOT FOUND THEN RETURN 'pedir_correo'; END IF;
  RETURN CASE WHEN v_fila.agregado_at IS NOT NULL THEN 'lista' ELSE 'esperando' END;
END $function$;

CREATE OR REPLACE FUNCTION public.app_android_registrar(p_dui text, p_email text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_dui   text := regexp_replace(coalesce(p_dui, ''), '\D', '', 'g');
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_emp   uuid;
  v_agregado timestamptz;
BEGIN
  PERFORM public.app_android_frenar();
  IF length(v_dui) <> 9 THEN RETURN 'no_empleado'; END IF;
  SELECT e.id INTO v_emp FROM public.employees e
   WHERE e.status = 'ACTIVO'
     AND regexp_replace(coalesce(e.dui, ''), '\D', '', 'g') = v_dui
   LIMIT 1;
  IF v_emp IS NULL THEN RETURN 'no_empleado'; END IF;
  IF length(v_email) > 254 OR v_email !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' THEN
    RAISE EXCEPTION 'CORREO_INVALIDO';
  END IF;

  SELECT agregado_at INTO v_agregado FROM public.app_pruebas_android WHERE employee_id = v_emp;
  IF v_agregado IS NOT NULL THEN RETURN 'lista'; END IF;

  INSERT INTO public.app_pruebas_android (employee_id, email)
  VALUES (v_emp, v_email)
  ON CONFLICT (employee_id) DO UPDATE
     SET email = EXCLUDED.email, updated_at = now()
   WHERE app_pruebas_android.agregado_at IS NULL
     AND app_pruebas_android.email IS DISTINCT FROM EXCLUDED.email;
  RETURN 'esperando';
END $function$;
