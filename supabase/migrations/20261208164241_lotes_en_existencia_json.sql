SET lock_timeout = '5s';
-- Los lotes con existencia de unos productos, para el aviso de viñetas que
-- conviven al cargar una compra (2026-12-08). Existencia de la cadena, sin
-- vencidos; la de los lotes que viven en GENERICO es la calculada
-- (`lotes_repartir_generico`). INVOKER: decide el RLS de `lotes`.
CREATE OR REPLACE FUNCTION public.lotes_en_existencia_json(p_product_ids integer[])
RETURNS json LANGUAGE sql STABLE
SET search_path = public, extensions AS $$
  SELECT coalesce(json_agg(to_json(t) ORDER BY t.product_id, t.vence NULLS LAST), '[]'::json) FROM (
    SELECT l.product_id, l.lote, l.origen, l.vence, l.vineta, l.vineta_unidades, l.vineta_confirmada,
           CASE WHEN l.en_generico OR (l.lote = 'INICIAL' AND l.existencia_calculada IS NOT NULL)
                THEN l.existencia_calculada
                ELSE (SELECT coalesce(sum(e.existencia), 0)::int FROM lote_existencias e
                      WHERE e.lote_id = l.id AND NOT e.vencidos) END AS existencia
    FROM lotes l
    WHERE l.product_id = ANY (p_product_ids)
  ) t
  WHERE t.existencia > 0
$$;
REVOKE EXECUTE ON FUNCTION public.lotes_en_existencia_json(integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lotes_en_existencia_json(integer[]) TO authenticated, service_role;
