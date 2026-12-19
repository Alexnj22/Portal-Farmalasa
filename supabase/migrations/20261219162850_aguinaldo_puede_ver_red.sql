-- La marca para la pantalla (Revisión y Diseño, 2026-12-19): si quien llama ve
-- el aguinaldo y la Quincena 25. Son el mismo permiso, así que es una sola
-- marca. Sale de `aguinaldo_alcance`, el mismo juez que usan las funciones:
-- la pantalla no ofrece la opción a quien la base le diría que no.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.aguinaldo_puede_ver_red()
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT json_build_object('ver', a.ve_todas, 'cargar', a.puede_cargar)
    FROM public.aguinaldo_alcance() a;
$function$;

REVOKE EXECUTE ON FUNCTION public.aguinaldo_puede_ver_red() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aguinaldo_puede_ver_red() TO authenticated, service_role;