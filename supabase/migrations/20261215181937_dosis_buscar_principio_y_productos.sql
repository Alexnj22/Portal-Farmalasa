SET lock_timeout = '5s';

-- «Nueva regla» de dosis: buscar el principio activo y ver sus productos
-- (pedido del usuario, 2026-12-15: «no me salen los principios activos ni los
-- productos ni la concentración»). Sólo leen. La clave se arma igual que
-- principio_clave(): sin tildes, MAYÚSCULAS, espacios simples, sin NO APLICA
-- ni INSUMO, y las moléculas de un producto unidas con ' + '.
-- DEFINER con dosis_valida: la pestaña es de quien valida dosis.

CREATE OR REPLACE FUNCTION public.dosis_principios_buscar(p_texto text)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_q text := upper(regexp_replace(btrim(public.f_unaccent(coalesce(p_texto, ''))), '\s+', ' ', 'g'));
BEGIN
  IF NOT public.dosis_valida(public.auth_employee_id()) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF length(v_q) < 2 THEN RETURN '[]'::json; END IF;
  RETURN coalesce((
    SELECT json_agg(json_build_object('clave', t.clave, 'productos', t.productos, 'reglas', t.reglas)
                    ORDER BY (position(v_q IN t.clave) = 1) DESC, t.productos DESC, t.clave)
      FROM (
        WITH m AS (
          SELECT a.product_id, upper(regexp_replace(btrim(public.f_unaccent(a.nombre)), '\s+', ' ', 'g')) AS m
            FROM public.product_active_principles a
            JOIN public.products p ON p.id = a.product_id AND p.activo IS DISTINCT FROM false
        ), claves AS (
          SELECT product_id, string_agg(DISTINCT m, ' + ' ORDER BY m) AS clave
            FROM m WHERE length(m) >= 3 AND m NOT LIKE 'NO APLICA%' AND m <> 'INSUMO'
           GROUP BY product_id
        ), todas AS (
          SELECT clave, count(*)::int AS productos FROM claves GROUP BY clave
          UNION ALL
          SELECT r.clave, 0 FROM public.dosis_reglas r WHERE r.estado <> 'retirada'
        )
        SELECT x.clave, max(x.productos)::int AS productos,
               (SELECT count(*)::int FROM public.dosis_reglas r WHERE r.clave = x.clave AND r.estado <> 'retirada') AS reglas
          FROM todas x
         WHERE position(v_q IN x.clave) > 0
         GROUP BY x.clave
         ORDER BY (position(v_q IN x.clave) = 1) DESC, max(x.productos) DESC, x.clave
         LIMIT 30
      ) t), '[]'::json);
END $$;

CREATE OR REPLACE FUNCTION public.dosis_productos_del_principio(p_clave text)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clave text := upper(regexp_replace(btrim(public.f_unaccent(coalesce(p_clave, ''))), '\s+', ' ', 'g'));
BEGIN
  IF NOT public.dosis_valida(public.auth_employee_id()) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF v_clave = '' THEN RETURN '[]'::json; END IF;
  RETURN coalesce((
    SELECT json_agg(to_json(t) ORDER BY t.nombre)
      FROM (
        SELECT p.id AS product_id, p.nombre,
               (SELECT pre.tipo FROM public.product_precios pp JOIN public.presentaciones pre ON pre.id = pp.id_presentacion
                 WHERE pp.product_id = p.id AND pp.activo ORDER BY coalesce(pp.factor, 1), pp.vineta DESC LIMIT 1) AS presentacion,
               (SELECT string_agg(btrim(a.nombre) || coalesce(' ' || nullif(btrim(a.concentracion), ''), ''), ' + ' ORDER BY a.orden NULLS LAST, a.nombre)
                  FROM public.product_active_principles a WHERE a.product_id = p.id) AS concentracion,
               d.unidad, d.mg_por_unidad, d.unidades_por_empaque, d.estado
          FROM public.products p
          LEFT JOIN public.dosis_producto d ON d.product_id = p.id
         WHERE p.activo IS DISTINCT FROM false
           AND p.id IN (SELECT a.product_id FROM public.product_active_principles a)
           AND public.principio_clave(p.id) = v_clave
      ) t), '[]'::json);
END $$;

REVOKE EXECUTE ON FUNCTION public.dosis_principios_buscar(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_productos_del_principio(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dosis_principios_buscar(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_productos_del_principio(text) TO authenticated, service_role;
