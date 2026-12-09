SET lock_timeout = '5s';

-- Filtro de resultados (2026-12-09, pedido del usuario): varias zonas y varios
-- lugares de campo a la vez. `zona` (texto) se queda para los clientes que
-- todavía lo mandan (la app); `zonas` y `lugares` son listas. El lugar se
-- compara por su CLAVE: la misma normalización con la que
-- `encuesta_cliente_ubicaciones` agrupa (sin mayúsculas ni espacios de sobra).
CREATE OR REPLACE FUNCTION public.encuesta_cliente_filtra(p_r encuesta_cliente_respuestas, p_f jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
    SELECT p_f IS NULL OR (
        (nullif(p_f ->> 'desde', '') IS NULL OR (p_r.created_at AT TIME ZONE 'America/El_Salvador')::date >= (p_f ->> 'desde')::date)
    AND (nullif(p_f ->> 'hasta', '') IS NULL OR (p_r.created_at AT TIME ZONE 'America/El_Salvador')::date <= (p_f ->> 'hasta')::date)
    AND (nullif(p_f ->> 'entrevistador', '') IS NULL OR p_r.entrevistador_id = (p_f ->> 'entrevistador')::uuid)
    AND (nullif(p_f ->> 'zona', '') IS NULL OR p_r.zona = p_f ->> 'zona')
    AND (jsonb_typeof(p_f -> 'zonas') IS DISTINCT FROM 'array' OR jsonb_array_length(p_f -> 'zonas') = 0
         OR p_r.zona IN (SELECT jsonb_array_elements_text(p_f -> 'zonas')))
    AND (jsonb_typeof(p_f -> 'lugares') IS DISTINCT FROM 'array' OR jsonb_array_length(p_f -> 'lugares') = 0
         OR (p_r.canal = 'campo'
             AND lower(regexp_replace(btrim(coalesce(p_r.lugar, '')), '\s+', ' ', 'g'))
                 IN (SELECT jsonb_array_elements_text(p_f -> 'lugares'))))
    AND (nullif(p_f ->> 'pregunta', '') IS NULL OR nullif(p_f ->> 'valor', '') IS NULL OR (
            CASE WHEN jsonb_typeof(p_r.respuestas -> (p_f ->> 'pregunta')) = 'array'
                 THEN EXISTS (SELECT 1 FROM jsonb_array_elements(p_r.respuestas -> (p_f ->> 'pregunta')) e
                               WHERE e #>> '{}' = p_f ->> 'valor')
                 ELSE coalesce(p_r.respuestas -> (p_f ->> 'pregunta') #>> '{}' = p_f ->> 'valor', false)
            END))
    );
$function$;

-- Cada lugar y cada punto llevan su `clave`: es lo que el filtro recibe de vuelta.
CREATE OR REPLACE FUNCTION public.encuesta_cliente_ubicaciones(p_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
    IF NOT public.auth_has_module_permission('encuestas_clientes','can_view') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    RETURN json_build_object(
        'puntos', (SELECT coalesce(json_agg(json_build_object(
                       'lat', r.lat, 'lng', r.lng, 'precision_m', r.precision_m, 'lugar', r.lugar,
                       'clave', lower(regexp_replace(btrim(coalesce(r.lugar, '')), '\s+', ' ', 'g')),
                       'nps', r.nps, 'fecha', r.created_at, 'zona', r.zona) ORDER BY r.created_at), '[]'::json)
                     FROM public.encuesta_cliente_respuestas r
                    WHERE r.encuesta_id = p_id AND r.canal = 'campo' AND r.lat IS NOT NULL),
        -- Por lugar escrito, sin distinguir mayúsculas ni espacios de sobra.
        'por_lugar', (SELECT coalesce(json_agg(json_build_object(
                          'lugar', x.lugar, 'clave', x.clave, 'respuestas', x.n, 'con_nps', x.con_nps, 'nps', x.nps,
                          'lat', x.lat, 'lng', x.lng, 'desde', x.desde, 'hasta', x.hasta) ORDER BY x.n DESC), '[]'::json)
                        FROM (SELECT lower(regexp_replace(btrim(coalesce(r.lugar, '')), '\s+', ' ', 'g')) clave,
                                     coalesce((array_agg(r.lugar ORDER BY r.created_at))[1], 'Sin nombre') lugar, count(*) n, count(r.nps) con_nps,
                                     CASE WHEN count(r.nps) > 0 THEN round((count(*) FILTER (WHERE r.nps >= 9)
                                          - count(*) FILTER (WHERE r.nps <= 6)) * 100.0 / count(r.nps)) END nps,
                                     avg(r.lat) lat, avg(r.lng) lng, min(r.created_at) desde, max(r.created_at) hasta
                                FROM public.encuesta_cliente_respuestas r
                               WHERE r.encuesta_id = p_id AND r.canal = 'campo'
                               GROUP BY 1) x)
    );
END $function$;
