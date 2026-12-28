-- Lecturas del histórico para la pantalla de Compras. Sólo leen y corren con los
-- permisos de quien pregunta: lo que se ve lo decide la política de cada tabla.
SET lock_timeout = '5s';

-- La lista, por páginas. Busca por número, proveedor o producto.
CREATE FUNCTION public.historico_compras_lista(p_branch bigint, p_fini date, p_ffin date, p_texto text DEFAULT NULL, p_proveedor text DEFAULT NULL,
                                               p_limite integer DEFAULT 50, p_salto integer DEFAULT 0) RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $f$
DECLARE v_texto text := nullif(btrim(coalesce(p_texto, '')), ''); v_prov text := nullif(p_proveedor, ''); v_pal jsonb; v_num bigint; v_prod bigint[];
BEGIN
  IF v_texto IS NOT NULL THEN
    v_pal := busqueda_palabras(v_texto);
    v_num := CASE WHEN v_texto ~ '^\d{1,15}$' THEN v_texto::bigint END;
    SELECT array_agg(id) INTO v_prod FROM historico_productos WHERE branch_id = p_branch AND (busqueda_coincide(v_pal, nombre) OR codigo = v_texto);
  END IF;
  RETURN (
    WITH c AS MATERIALIZED (
      SELECT x.compra, max(x.fecha) AS fecha, max(x.proveedor) AS proveedor, count(*) AS productos, sum(x.cantidad * x.costo) AS total,
             bool_or(x.producto_id = ANY (v_prod)) AS con_producto
        FROM historico_compras x
       WHERE x.branch_id = p_branch AND x.fecha BETWEEN p_fini AND p_ffin GROUP BY 1
    ), prov AS MATERIALIZED (
      SELECT q.proveedor FROM (SELECT DISTINCT proveedor FROM c) q WHERE v_texto IS NOT NULL AND busqueda_coincide(v_pal, q.proveedor)
    ), f AS MATERIALIZED (
      SELECT * FROM c
       WHERE (v_prov IS NULL OR c.proveedor = v_prov)
         AND (v_texto IS NULL OR c.compra = v_num OR c.con_producto OR c.proveedor IN (SELECT proveedor FROM prov))
    )
    SELECT json_build_object(
      'cuantas', (SELECT count(*) FROM f), 'suma', (SELECT round(coalesce(sum(total), 0), 2) FROM f),
      'proveedores', (SELECT coalesce(json_agg(q.proveedor ORDER BY q.proveedor), '[]') FROM (SELECT DISTINCT proveedor FROM c WHERE proveedor IS NOT NULL) q),
      'filas', (SELECT coalesce(json_agg(p ORDER BY p.fecha DESC, p.compra DESC), '[]') FROM (
          SELECT compra, fecha, proveedor, productos, round(total, 2) AS total FROM f ORDER BY fecha DESC, compra DESC
           LIMIT least(greatest(p_limite, 1), 500) OFFSET greatest(p_salto, 0)) p)));
END $f$;

CREATE FUNCTION public.historico_compra_detalle(p_branch bigint, p_compra bigint) RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions AS $f$
BEGIN
  RETURN (SELECT coalesce(json_agg(q ORDER BY q.numero), '[]') FROM (
    SELECT x.numero, p.codigo, p.nombre AS descripcion, x.cantidad, x.costo, round(x.cantidad * x.costo, 2) AS total
      FROM historico_compras x JOIN historico_productos p ON p.id = x.producto_id
     WHERE x.branch_id = p_branch AND x.compra = p_compra) q);
END $f$;

-- Lo comprado, por producto: el más reciente primero.
CREATE FUNCTION public.historico_compras_productos(p_branch bigint, p_texto text DEFAULT NULL, p_limite integer DEFAULT 50, p_salto integer DEFAULT 0) RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $f$
DECLARE v_texto text := nullif(btrim(coalesce(p_texto, '')), ''); v_pal jsonb;
BEGIN
  IF v_texto IS NOT NULL THEN v_pal := busqueda_palabras(v_texto); END IF;
  RETURN (
    WITH x AS (
      SELECT c.*, row_number() OVER (PARTITION BY c.producto_id ORDER BY c.fecha DESC, c.numero DESC) AS rn
        FROM historico_compras c WHERE c.branch_id = p_branch
    ), f AS MATERIALIZED (
      SELECT p.id, p.nombre, p.codigo, max(x.fecha) AS ultima, min(x.fecha) AS primera, count(DISTINCT x.compra) AS veces, sum(x.cantidad) AS unidades,
             round(sum(x.cantidad * x.costo) / nullif(sum(x.cantidad), 0), 4) AS costo_promedio,
             max(x.costo) FILTER (WHERE x.rn = 1) AS ultimo_costo, max(x.costo) FILTER (WHERE x.rn = 2) AS costo_anterior,
             max(x.proveedor) FILTER (WHERE x.rn = 1) AS proveedor
        FROM x JOIN historico_productos p ON p.id = x.producto_id
       WHERE v_texto IS NULL OR busqueda_coincide(v_pal, p.nombre) OR p.codigo = v_texto
       GROUP BY p.id, p.nombre, p.codigo
    )
    SELECT json_build_object('cuantas', (SELECT count(*) FROM f), 'filas', (SELECT coalesce(json_agg(q ORDER BY q.ultima DESC, q.nombre, q.id), '[]') FROM (
      SELECT * FROM f ORDER BY ultima DESC, nombre, id LIMIT least(greatest(p_limite, 1), 500) OFFSET greatest(p_salto, 0)) q)));
END $f$;

DO $m$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['historico_compras_lista(bigint,date,date,text,text,integer,integer)', 'historico_compra_detalle(bigint,bigint)',
                           'historico_compras_productos(bigint,text,integer,integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END $m$;
NOTIFY pgrst, 'reload schema';
