-- Lecturas del histórico para la pantalla de Ventas. Sólo leen y corren con los
-- permisos de quien pregunta: lo que se ve lo decide la política de cada tabla.
SET lock_timeout = '5s';

CREATE FUNCTION public.historico_ventas_resumen(p_branch bigint, p_fini date, p_ffin date) RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $f$
BEGIN
  RETURN (SELECT json_build_object('ventas', count(*), 'total', round(coalesce(sum(total), 0), 2), 'vendedores', count(DISTINCT vendedor_id),
                                   'primera', (SELECT min(fecha) FROM historico_ventas WHERE branch_id = p_branch),
                                   'ultima', (SELECT max(fecha) FROM historico_ventas WHERE branch_id = p_branch))
            FROM historico_ventas WHERE branch_id = p_branch AND fecha BETWEEN p_fini AND p_ffin);
END $f$;

-- La lista, por páginas. Busca por número, vendedor o producto.
CREATE FUNCTION public.historico_ventas_lista(p_branch bigint, p_fini date, p_ffin date, p_texto text DEFAULT NULL, p_orden text DEFAULT 'fecha',
                                              p_asc boolean DEFAULT false, p_limite integer DEFAULT 50, p_salto integer DEFAULT 0) RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $f$
DECLARE v_texto text := nullif(btrim(coalesce(p_texto, '')), ''); v_pal jsonb; v_num bigint; v_vend bigint[]; v_prod bigint[];
BEGIN
  IF v_texto IS NOT NULL THEN
    v_pal := busqueda_palabras(v_texto);
    v_num := CASE WHEN v_texto ~ '^\d{1,15}$' THEN v_texto::bigint END;
    SELECT array_agg(id) INTO v_vend FROM historico_vendedores WHERE branch_id = p_branch AND busqueda_coincide(v_pal, nombre);
    SELECT array_agg(id) INTO v_prod FROM historico_productos WHERE branch_id = p_branch AND (busqueda_coincide(v_pal, nombre) OR codigo = v_texto);
  END IF;
  RETURN (
    WITH f AS MATERIALIZED (
      SELECT v.id, v.numero, v.fecha, v.hora, v.total, v.vendedor_id
        FROM historico_ventas v
       WHERE v.branch_id = p_branch AND v.fecha BETWEEN p_fini AND p_ffin
         AND (v_texto IS NULL OR v.numero = v_num OR v.vendedor_id = ANY (v_vend)
              OR v.id IN (SELECT l.venta_id FROM historico_venta_lineas l WHERE l.producto_id = ANY (v_prod)))
    ), pagina AS (
      SELECT f.*, d.nombre AS vendedor FROM f LEFT JOIN historico_vendedores d ON d.id = f.vendedor_id
       ORDER BY CASE WHEN p_orden = 'total' AND p_asc THEN f.total END, CASE WHEN p_orden = 'total' AND NOT p_asc THEN f.total END DESC,
                CASE WHEN p_orden = 'numero' AND p_asc THEN f.numero END, CASE WHEN p_orden = 'numero' AND NOT p_asc THEN f.numero END DESC,
                CASE WHEN p_orden = 'vendedor' AND p_asc THEN d.nombre END, CASE WHEN p_orden = 'vendedor' AND NOT p_asc THEN d.nombre END DESC,
                CASE WHEN p_asc AND p_orden = 'fecha' THEN f.fecha END, CASE WHEN p_asc AND p_orden = 'fecha' THEN f.hora END,
                f.fecha DESC, f.hora DESC, f.id DESC
       LIMIT least(greatest(p_limite, 1), 500) OFFSET greatest(p_salto, 0)
    )
    SELECT json_build_object('cuantas', (SELECT count(*) FROM f), 'suma', (SELECT round(coalesce(sum(total), 0), 2) FROM f),
                             'filas', (SELECT coalesce(json_agg(to_json(p)), '[]') FROM (SELECT id, numero, fecha, hora, total, vendedor FROM pagina) p)));
END $f$;

CREATE FUNCTION public.historico_venta_detalle(p_venta bigint) RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions AS $f$
BEGIN
  RETURN (SELECT coalesce(json_agg(q ORDER BY q.orden), '[]') FROM (
    SELECT l.orden, coalesce(p.nombre, l.servicio) AS descripcion, l.servicio IS NOT NULL AS servicio, l.cantidad,
           CASE WHEN l.cantidad <> 0 THEN round((l.monto / l.cantidad)::numeric, 4) END AS precio, round(l.monto::numeric, 2) AS total
      FROM historico_venta_lineas l LEFT JOIN historico_productos p ON p.id = l.producto_id
     WHERE l.venta_id = p_venta) q);
END $f$;

CREATE FUNCTION public.historico_ventas_vendedores(p_branch bigint, p_fini date, p_ffin date) RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $f$
BEGIN
  RETURN (
    WITH dia AS (
      SELECT vendedor_id, fecha, count(*) AS ventas, sum(total) AS total
        FROM historico_ventas WHERE branch_id = p_branch AND fecha BETWEEN p_fini AND p_ffin GROUP BY 1, 2
    )
    SELECT coalesce(json_agg(q ORDER BY q.total DESC), '[]') FROM (
      SELECT d.id, d.nombre, sum(x.ventas)::int AS ventas, round(sum(x.total), 2) AS total,
             json_agg(json_build_object('fecha', x.fecha, 'ventas', x.ventas, 'total', round(x.total, 2)) ORDER BY x.fecha DESC) AS dias
        FROM dia x JOIN historico_vendedores d ON d.id = x.vendedor_id GROUP BY 1, 2) q);
END $f$;

CREATE FUNCTION public.historico_ventas_productos(p_branch bigint, p_fini date, p_ffin date) RETURNS json
LANGUAGE plpgsql STABLE SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $f$
BEGIN
  RETURN (
    WITH l AS (
      SELECT x.producto_id, x.servicio, sum(x.cantidad * x.multiplicador) AS u, sum(x.monto) AS m, count(DISTINCT x.venta_id) AS v
        FROM historico_ventas f JOIN historico_venta_lineas x ON x.venta_id = f.id
       WHERE f.branch_id = p_branch AND f.fecha BETWEEN p_fini AND p_ffin GROUP BY 1, 2
    )
    SELECT coalesce(json_agg(q ORDER BY q.total DESC), '[]') FROM (
      SELECT coalesce(p.id::text, 's:' || l.servicio) AS id, coalesce(p.nombre, l.servicio) AS nombre, p.codigo, l.servicio IS NOT NULL AS servicio,
             b.nombre AS laboratorio, round(l.u::numeric, 2) AS unidades, round(l.m::numeric, 2) AS total, l.v AS ventas
        FROM l LEFT JOIN historico_productos p ON p.id = l.producto_id
        LEFT JOIN products n ON n.id = p.product_id AND p.estado IN ('segura', 'probable') LEFT JOIN laboratorios b ON b.id = n.laboratorio_id) q);
END $f$;

DO $m$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['historico_ventas_resumen(bigint,date,date)', 'historico_ventas_lista(bigint,date,date,text,text,boolean,integer,integer)',
                           'historico_venta_detalle(bigint)', 'historico_ventas_vendedores(bigint,date,date)', 'historico_ventas_productos(bigint,date,date)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END $m$;
NOTIFY pgrst, 'reload schema';
