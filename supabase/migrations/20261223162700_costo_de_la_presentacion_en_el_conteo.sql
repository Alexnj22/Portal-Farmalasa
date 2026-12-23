SET lock_timeout = '5s';

-- El costo de un renglón del conteo se buscaba por el NOMBRE de la presentación.
-- La existencia trae algunas con un espacio al final («CAJA »): no coincidían y
-- caían al costo más bajo, el de la unidad. Una caja de 50 valía lo de un blíster
-- y el faltante salía 50 veces menor. Ahora se busca por cuántas unidades trae, la
-- misma clave con la que se agrupa el renglón; el nombre sólo desempata.
-- Misma firma y mismos permisos: la usan las cinco funciones que crean renglones.
CREATE OR REPLACE FUNCTION public.conteo_costo_unitario(p_product_id integer, p_presentacion text)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH k AS MATERIALIZED (SELECT substring(public.conteo_grupo_key(p_product_id, p_presentacion) FROM '^F(\d+)$')::int f)
  -- Sin esa presentación en la lista de precios: lo que cuesta la unidad por las
  -- que trae. Sin saber cuántas trae: el más bajo, como antes.
  SELECT CASE WHEN pp.factor = k.f OR k.f IS NULL OR coalesce(pp.factor, 0) <= 0 THEN pp.costo ELSE round(pp.costo / pp.factor * k.f, 4) END
  FROM k, public.product_precios pp
  LEFT JOIN public.presentaciones pr ON pr.id = pp.id_presentacion
  WHERE pp.product_id = p_product_id
    AND pp.activo = true
  ORDER BY (pp.factor IS NOT DISTINCT FROM k.f) DESC, (btrim(upper(pr.tipo)) IS NOT DISTINCT FROM btrim(upper(p_presentacion))) DESC, pp.costo
  LIMIT 1;
$function$;
