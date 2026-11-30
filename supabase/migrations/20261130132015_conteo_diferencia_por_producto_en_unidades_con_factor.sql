-- La diferencia del conteo en UNIDADES se multiplica por el FACTOR de la
-- presentación, no por `mult` (2026-11-30). `mult` vale 1 en un grupo que se
-- contó en una sola presentación aunque sea un blíster de 10: ALERFIN, lote
-- 96A, +5 blísters salía +5 unidades en vez de +50. Con el factor, los
-- grupos mixtos dan lo mismo (ahí factor = mult) y los demás dan bien.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.conteo_diferencia_por_producto(p_conteo uuid)
 RETURNS TABLE(erp_product_id integer, unidades integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH neto AS MATERIALIZED (SELECT * FROM public.conteo_lineas_netas(p_conteo)),
  it AS MATERIALIZED (
    SELECT ci.erp_product_id, ci.is_vencidos, ci.diferencia, nt.factor,
           bool_or(coalesce(nt.grupo_mixto, false))
             OVER (PARTITION BY ci.erp_product_id, ci.is_vencidos) AS prod_mixto
      FROM public.conteo_inventario_items ci
      LEFT JOIN neto nt ON nt.item_id = ci.id
     WHERE ci.conteo_id = p_conteo
  ),
  por_area AS (
    SELECT it.erp_product_id, it.is_vencidos,
           -- QUÉ producto tiene diferencia: la regla de conteo_cifras_por_producto.
           coalesce(sum(it.diferencia * CASE WHEN it.prod_mixto THEN coalesce(it.factor, 1) ELSE 1 END), 0) AS neto_u,
           -- CUÁNTAS unidades: cada presentación por su factor.
           coalesce(sum(coalesce(it.diferencia, 0) * coalesce(it.factor, 1)), 0) AS unidades
      FROM it GROUP BY 1, 2
  )
  SELECT p.erp_product_id, sum(p.unidades)::int
    FROM por_area p
   GROUP BY p.erp_product_id
  HAVING bool_or(p.neto_u <> 0);
$function$;
REVOKE EXECUTE ON FUNCTION public.conteo_diferencia_por_producto(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_diferencia_por_producto(uuid) TO service_role;
