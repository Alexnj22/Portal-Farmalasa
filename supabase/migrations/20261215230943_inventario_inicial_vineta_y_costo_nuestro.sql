SET lock_timeout = '5s';

-- Inventario inicial: la viñeta que trae la caja (por la presentación contada)
-- y nuestro costo escrito a mano cuando el catálogo no lo tiene.

ALTER TABLE public.inventario_inicial_lineas ADD COLUMN IF NOT EXISTS vineta numeric CHECK (vineta > 0);

-- `costo_unidad` es el de ellos; `costo_nuestro`, el nuestro. Cualquiera solo.
ALTER TABLE public.inventario_inicial_costos
  ALTER COLUMN costo_unidad DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS costo_nuestro numeric CHECK (costo_nuestro > 0),
  DROP CONSTRAINT IF EXISTS inventario_inicial_costos_alguno,
  ADD CONSTRAINT inventario_inicial_costos_alguno CHECK (costo_unidad IS NOT NULL OR costo_nuestro IS NOT NULL);

-- Cambia la firma: se quita la vieja, o la llamada sin viñeta queda ambigua.
DROP FUNCTION IF EXISTS public.inventario_inicial_anotar(bigint, uuid, text, integer, text, text, integer, text, date, integer);
CREATE OR REPLACE FUNCTION public.inventario_inicial_anotar(
  p_id bigint, p_clave uuid, p_codigo text, p_product_id integer, p_descripcion text,
  p_presentacion text, p_factor integer, p_lote text, p_vence date, p_cantidad integer,
  p_vineta numeric DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_id bigint; v_estado text; v_reg boolean; v_per boolean; v_lote text := nullif(upper(btrim(p_lote)), '');
BEGIN
  IF NOT (inventario_inicial_dirige() OR p_id IN (SELECT inventario_inicial_mios())) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT id INTO v_id FROM inventario_inicial_lineas WHERE clave = p_clave AND inventario_id = p_id;
  IF FOUND THEN RETURN v_id; END IF;
  SELECT estado INTO v_estado FROM inventario_inicial WHERE id = p_id FOR KEY SHARE;
  IF v_estado IS DISTINCT FROM 'ABIERTO' THEN RAISE EXCEPTION 'INVENTARIO_CERRADO'; END IF;
  IF p_vence IS NOT NULL AND (p_vence < DATE '2015-01-01' OR p_vence > current_date + interval '15 years') THEN
    RAISE EXCEPTION 'VENCE_FUERA_DE_RANGO'; END IF;
  IF p_vineta < 0 THEN RAISE EXCEPTION 'VINETA_NO_VALIDA'; END IF;
  IF p_product_id IS NOT NULL THEN
    SELECT coalesce(regulado, false), coalesce(perecedero, false) INTO v_reg, v_per FROM products WHERE id = p_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
    IF nullif(btrim(p_presentacion), '') IS NULL THEN RAISE EXCEPTION 'PRESENTACION_REQUERIDA'; END IF;
    IF v_reg AND (v_lote IS NULL OR conteo_lote_es_generico(v_lote)) THEN RAISE EXCEPTION 'LOTE_REQUERIDO'; END IF;
    IF (v_reg OR v_per) AND p_vence IS NULL THEN RAISE EXCEPTION 'VENCE_REQUERIDO'; END IF;
  END IF;
  INSERT INTO inventario_inicial_lineas (inventario_id, clave, codigo, product_id, descripcion, presentacion, factor, lote, vence, cantidad, contado_por, vineta)
  VALUES (p_id, p_clave, nullif(btrim(p_codigo), ''), p_product_id, nullif(btrim(p_descripcion), ''),
          nullif(btrim(p_presentacion), ''), coalesce(p_factor, 1), v_lote, p_vence, p_cantidad, auth_employee_id(), nullif(p_vineta, 0))
  ON CONFLICT (clave) DO NOTHING RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_anotar(bigint, uuid, text, integer, text, text, integer, text, date, integer, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_anotar(bigint, uuid, text, integer, text, text, integer, text, date, integer, numeric) TO authenticated, service_role;

-- Cada fila trae `costo_unidad`, `costo_nuestro` o los dos; el que no viene no
-- se borra. `origen` habla del costo de ellos: lo escrito a mano no lo pisa el listado.
CREATE OR REPLACE FUNCTION public.inventario_inicial_poner_costos(p_id bigint, p_filas jsonb, p_origen text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE n int;
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF p_origen IS NULL OR p_origen NOT IN ('mano', 'listado') THEN RAISE EXCEPTION 'ORIGEN_NO_VALIDO'; END IF;
  INSERT INTO inventario_inicial_costos AS c (inventario_id, product_id, costo_unidad, costo_nuestro, origen, puesto_por)
  SELECT p_id, r.product_id, max(r.costo_unidad) FILTER (WHERE r.costo_unidad > 0),
         max(r.costo_nuestro) FILTER (WHERE r.costo_nuestro > 0), p_origen, auth_employee_id()
  FROM jsonb_to_recordset(p_filas) AS r(product_id integer, costo_unidad numeric, costo_nuestro numeric)
  WHERE r.costo_unidad > 0 OR r.costo_nuestro > 0
  GROUP BY r.product_id
  ON CONFLICT (inventario_id, product_id) DO UPDATE
    SET costo_unidad = CASE WHEN EXCLUDED.costo_unidad IS NOT NULL AND (EXCLUDED.origen = 'mano' OR c.origen = 'listado' OR c.costo_unidad IS NULL)
                            THEN EXCLUDED.costo_unidad ELSE c.costo_unidad END,
        origen = CASE WHEN EXCLUDED.costo_unidad IS NOT NULL AND (EXCLUDED.origen = 'mano' OR c.origen = 'listado' OR c.costo_unidad IS NULL)
                      THEN EXCLUDED.origen ELSE c.origen END,
        costo_nuestro = coalesce(EXCLUDED.costo_nuestro, c.costo_nuestro),
        puesto_por = EXCLUDED.puesto_por, updated_at = now()
    WHERE (EXCLUDED.costo_unidad IS DISTINCT FROM c.costo_unidad AND EXCLUDED.costo_unidad IS NOT NULL
           AND (EXCLUDED.origen = 'mano' OR c.origen = 'listado' OR c.costo_unidad IS NULL))
       OR (EXCLUDED.costo_nuestro IS DISTINCT FROM c.costo_nuestro AND EXCLUDED.costo_nuestro IS NOT NULL);
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_COSTOS', p_id::text, jsonb_build_object('origen', p_origen, 'filas', n), 'ADMIN_PANEL');
  RETURN n;
END $$;

-- Nuestro costo: el del catálogo y, si no hay, el escrito a mano.
CREATE OR REPLACE FUNCTION public.inventario_inicial_comparar(p_id bigint) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  RETURN (
    WITH l AS (
      SELECT product_id, sum(cantidad * factor) unidades FROM inventario_inicial_lineas
      WHERE inventario_id = p_id AND anulada_at IS NULL AND product_id IS NOT NULL GROUP BY 1
    ), n AS (
      SELECT DISTINCT ON (pp.product_id) pp.product_id, pp.costo / pp.factor costo, pp.vineta / pp.factor precio
      FROM product_precios pp JOIN l USING (product_id)
      WHERE pp.activo AND pp.factor > 0 ORDER BY pp.product_id, pp.factor, pp.id
    )
    SELECT coalesce(json_agg(json_build_object(
      'product_id', p.id, 'nombre', p.nombre, 'unidades', l.unidades,
      'costo_ellos', c.costo_unidad, 'costo_nuestro', coalesce(nullif(n.costo, 0), c.costo_nuestro), 'precio_nuestro', n.precio) ORDER BY p.nombre), '[]'::json)
    FROM l JOIN products p ON p.id = l.product_id
    LEFT JOIN n ON n.product_id = l.product_id
    LEFT JOIN inventario_inicial_costos c ON c.inventario_id = p_id AND c.product_id = l.product_id);
END $$;

CREATE OR REPLACE FUNCTION public.inventario_inicial_permisos(p_id bigint DEFAULT NULL)
RETURNS json
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT json_build_object(
    'puede_contar', public.inventario_inicial_dirige() OR (p_id IS NOT NULL AND p_id IN (SELECT public.inventario_inicial_mios())),
    'puede_crear_producto', coalesce(public.auth_has_module_permission('productos_editar_datos', 'can_view'), false) AND coalesce(public.auth_no_bloqueado(), false),
    'puede_cambiar_precio', coalesce(public.auth_has_module_permission('productos_editar_precios', 'can_view'), false) AND coalesce(public.auth_no_bloqueado(), false),
    'puede_resolver', public.inventario_inicial_dirige(),
    'puede_ver_costos', public.inventario_inicial_dirige(),
    'puede_cerrar', public.inventario_inicial_dirige(),
    'puede_aprobar', public.inventario_inicial_dirige(),
    'guarda_vineta', true);
$$;
