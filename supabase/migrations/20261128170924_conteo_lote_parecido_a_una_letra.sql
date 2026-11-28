-- LOTE_PARECIDO más estricto: «parecido» = a una letra de distancia (una
-- cambiada, una de más o una de menos). Con «mismos 6 primeros» salían lotes
-- seguidos del mismo laboratorio (L2509013 contra L2509029), que no son error.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.conteo_lote_a_una_letra(a text, b text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $function$
  SELECT a <> b AND (
    -- Misma longitud, una letra distinta.
    (length(a) = length(b)
     AND (SELECT count(*) FROM generate_series(1, length(a)) k WHERE substr(a, k, 1) <> substr(b, k, 1)) = 1)
    -- Una letra de más en `a` o en `b`.
    OR (length(a) = length(b) + 1
        AND EXISTS (SELECT 1 FROM generate_series(1, length(a)) k WHERE left(a, k - 1) || substr(a, k + 1) = b))
    OR (length(b) = length(a) + 1
        AND EXISTS (SELECT 1 FROM generate_series(1, length(b)) k WHERE left(b, k - 1) || substr(b, k + 1) = a)));
$function$;

REVOKE EXECUTE ON FUNCTION public.conteo_lote_a_una_letra(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_lote_a_una_letra(text, text) TO authenticated, service_role;

DO $mig$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.conteo_caja_problemas_de(uuid)'::regprocedure);
  v_new := replace(v_def,
    E'    AND (left(n.a, 6) = left(n.b, 6) OR n.a LIKE n.b || ''%'' OR n.b LIKE n.a || ''%'')\n',
    E'    AND public.conteo_lote_a_una_letra(n.a, n.b)\n');
  IF v_new = v_def THEN RAISE EXCEPTION 'conteo_caja_problemas_de: no se encontró la regla de parecido'; END IF;
  EXECUTE v_new;
END
$mig$;
