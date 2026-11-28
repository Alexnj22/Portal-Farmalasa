SET lock_timeout = '5s';

-- Una letra CAMBIADA es casi siempre el lote vecino del mismo laboratorio
-- (101436 / 101437): no es error. Queda una letra de más o de menos, que es
-- donde cae la «L» del lote impreso (SVF11391 / LSVF11391) y el dígito comido.
CREATE OR REPLACE FUNCTION public.conteo_lote_a_una_letra(a text, b text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $function$
  SELECT a <> b AND (
    (length(a) = length(b) + 1
     AND EXISTS (SELECT 1 FROM generate_series(1, length(a)) k WHERE left(a, k - 1) || substr(a, k + 1) = b))
    OR (length(b) = length(a) + 1
        AND EXISTS (SELECT 1 FROM generate_series(1, length(b)) k WHERE left(b, k - 1) || substr(b, k + 1) = a)));
$function$;
