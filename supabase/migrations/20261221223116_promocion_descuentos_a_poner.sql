-- Los % automáticos de la ficha mientras el precio de una promoción está fijo
-- (decisión del usuario, 2026-12-21): «en el ERP si un producto tiene
-- porcentaje de descuento siempre se va a calcular… ponerlos a 0 … y luego que
-- termine la promoción vuelves a asignarle el precio del porcentaje».
--
-- Lo consulta `precios-catalogo` al enviar los precios de un producto:
--   · con el precio fijo vigente → 0 en cada % que la foto trae lleno;
--   · si queda por enviar la restauración de la promoción → los % de la foto;
--   · si no → NULL, y viajan los % de la regla como siempre.
-- La foto (`precios_antes`) lleva `product_id` y `descuentos`: el renglón se
-- puede borrar (quitar_renglon) y el historial queda con renglon_id NULL.
-- jsonb-agg: arma un arreglo de 7 % (las casillas de la ficha), nunca más.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.promocion_descuentos_a_poner(p_product_id integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT CASE
    WHEN f.d IS NULL THEN NULL
    WHEN v.r IS NOT NULL THEN (
      SELECT jsonb_agg(CASE WHEN x IS NULL OR btrim(x) = '' THEN NULL ELSE to_jsonb(0) END ORDER BY i)
      FROM jsonb_array_elements_text(f.d) WITH ORDINALITY t(x, i))
    WHEN EXISTS (SELECT 1 FROM public.precio_cambios c
                  WHERE c.product_id = p_product_id AND c.origen = 'promocion'
                    AND c.erp_aplica AND c.erp_enviado_at IS NULL) THEN f.d
    ELSE NULL END
  FROM (SELECT public.promocion_precio_fijo_vigente(p_product_id) AS r) v
  LEFT JOIN LATERAL (
    SELECT h.valor_antes::jsonb->'descuentos' AS d
    FROM public.promocion_historial h
    WHERE h.evento = 'precios_antes' AND h.valor_antes::jsonb->>'product_id' = p_product_id::text
      AND jsonb_typeof(h.valor_antes::jsonb->'descuentos') = 'array'
    ORDER BY h.id DESC LIMIT 1) f ON true;
$$;
REVOKE EXECUTE ON FUNCTION public.promocion_descuentos_a_poner(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promocion_descuentos_a_poner(integer) TO service_role;
