SET lock_timeout = '5s';
-- Retiros (paso 7 de lotes, 2026-12-10): buscar el lote que hay que retirar,
-- por su número o por el producto. El producto se busca con la regla única
-- (`busqueda_productos`); el número de lote, exacto o por el comienzo
-- (los lotes se guardan en mayúsculas y sin espacios en los extremos).
-- Devuelve hasta 60 lotes, con lo que queda en toda la red (impresa o
-- calculada, como Vencimientos) y si está bloqueado.

CREATE OR REPLACE FUNCTION public.lotes_buscar_json(p_q text)
RETURNS json LANGUAGE plpgsql STABLE
SET search_path = public, extensions AS $$
DECLARE q text := upper(btrim(coalesce(p_q, '')));
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF length(q) < 2 THEN RETURN '[]'::json; END IF;
  RETURN (
    WITH prod AS (
      SELECT b.id, b.puntaje FROM public.busqueda_productos(p_q, false, false, false, false) b
      ORDER BY b.puntaje DESC LIMIT 15
    ), cand AS (
      SELECT l.*, 1000::numeric AS orden FROM lotes l WHERE l.lote LIKE replace(replace(q, '%', ''), '_', '\_') || '%'
      UNION
      SELECT l.*, p.puntaje AS orden FROM lotes l JOIN prod p ON p.id = l.product_id
    ), con AS (
      SELECT c.id, c.product_id, c.lote, c.vence, c.proveedor_nombre, c.bloqueado_at, c.bloqueo_motivo, c.orden,
        CASE WHEN c.en_generico
          THEN (SELECT coalesce(sum(x.existencia), 0) FROM lote_existencias_calculadas x WHERE x.lote_id = c.id AND x.existencia > 0)
          ELSE (SELECT coalesce(sum(e.existencia), 0) FROM lote_existencias e WHERE e.lote_id = c.id AND e.existencia > 0)
        END AS existencia
      FROM cand c
    )
    SELECT coalesce(json_agg(json_build_object(
        'lote_id', con.id, 'product_id', con.product_id, 'nombre', pr.nombre, 'lote', con.lote, 'vence', con.vence,
        'proveedor', con.proveedor_nombre, 'existencia', con.existencia,
        'bloqueado', con.bloqueado_at IS NOT NULL, 'bloqueo_motivo', con.bloqueo_motivo)
      ORDER BY con.orden DESC, (con.existencia > 0) DESC, con.vence DESC NULLS LAST), '[]'::json)
    FROM (SELECT * FROM con ORDER BY orden DESC, (existencia > 0) DESC, vence DESC NULLS LAST LIMIT 60) con
    JOIN products pr ON pr.id = con.product_id
  );
END $$;
REVOKE EXECUTE ON FUNCTION public.lotes_buscar_json(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lotes_buscar_json(text) TO authenticated, service_role;
