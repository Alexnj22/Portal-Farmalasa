SET lock_timeout = '5s';

-- «Contó 15 unidad»: el plural de una presentación (2026-12-10).
--
-- `unidades_en_presentaciones` sólo le ponía «s» al tipo que termina en vocal:
-- «unidad», «par», «gel» quedaban en singular («15 unidad»), y los tipos con
-- medida («caja x 30», «frasco x 120 ml») nunca se pluralizaban porque
-- terminan en número. Ahora se pluraliza la PRIMERA palabra del tipo —la que
-- nombra la presentación—: vocal → «s» («2 cajas x 30»), d/l/r/n/j/z → «es»
-- (z → «ces») («15 unidades», «3 pares»). Se quedan como están: lo que ya
-- termina en «s» («gotas»), «blister» y «spray» (así los dice el personal),
-- y los tipos que empiezan con un número o con «media» («media docena»,
-- «dos bolsas»). La cantidad 1 no cambia nada.
--
-- La usan Consultas de existencia, Revisión de factor y la app por igual.

CREATE OR REPLACE FUNCTION public.plural_de_presentacion(p_tipo text, p_n integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE
    WHEN p_n = 1 OR p_tipo IS NULL OR p_tipo = '' THEN p_tipo
    ELSE (
      SELECT CASE
        WHEN w ~ 's$' OR w IN ('blister', 'spray', 'media', 'dos', 'tres', 'diez', 'oferta') OR w ~ '^[0-9]' THEN p_tipo
        WHEN w ~ '[aeiouáéíóú]$' THEN w || 's' || resto
        WHEN w ~ 'z$' THEN left(w, -1) || 'ces' || resto
        WHEN w ~ '[dlrnj]$' THEN w || 'es' || resto
        ELSE p_tipo
      END
      FROM (SELECT split_part(p_tipo, ' ', 1) AS w,
                   substr(p_tipo, length(split_part(p_tipo, ' ', 1)) + 1) AS resto) x)
  END;
$function$;

REVOKE EXECUTE ON FUNCTION public.plural_de_presentacion(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.plural_de_presentacion(text, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.unidades_en_presentaciones(p_producto integer, p_unidades integer)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_resto int := abs(coalesce(p_unidades, 0));
  v_partes text[] := '{}';
  v_n int;
  r record;
BEGIN
  IF v_resto = 0 THEN RETURN '0'; END IF;
  FOR r IN
    SELECT DISTINCT lower(trim(pr.tipo)) tipo, pp.factor
      FROM public.product_precios pp JOIN public.presentaciones pr ON pr.id = pp.id_presentacion
     WHERE pp.product_id = p_producto AND pp.activo AND pp.factor > 0
     ORDER BY pp.factor DESC
  LOOP
    IF v_resto >= r.factor THEN
      v_n := v_resto / r.factor;
      v_partes := v_partes || (v_n::text || ' ' || public.plural_de_presentacion(r.tipo, v_n));
      v_resto := v_resto % r.factor;
    END IF;
  END LOOP;
  IF v_resto > 0 THEN v_partes := v_partes || (v_resto::text || ' unidad' || CASE WHEN v_resto = 1 THEN '' ELSE 'es' END); END IF;
  RETURN array_to_string(v_partes, ' y ');
END $function$;
