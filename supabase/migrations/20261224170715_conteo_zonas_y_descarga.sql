SET lock_timeout = '5s';

-- Conteo por zonas, parte 2 (2026-12-22): ver, armar, tomar y terminar zonas;
-- bajar el conteo al teléfono para contar sin internet; lo último contado.

-- La puerta de todas: permiso, bloqueo y sucursal, en un solo sitio.
CREATE FUNCTION public.conteo_abrir_puerta(p_conteo_id uuid, p_accion text) RETURNS public.conteos_inventario
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario;
BEGIN
  SELECT * INTO v_c FROM conteos_inventario WHERE id = p_conteo_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', p_accion), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND v_c.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  RETURN v_c;
END $$;

-- Sin cantidades del sistema: se cuenta a ciegas.
CREATE FUNCTION public.conteo_zonas_ver(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_view'); v_yo uuid := auth_employee_id();
BEGIN
  RETURN json_build_object(
    'conteo', (SELECT json_build_object('id', v_c.id, 'nombre', b.name, 'estado', v_c.status, 'sucursal', b.name,
                 'contados', count(i.id) FILTER (WHERE i.fisico_cantidad IS NOT NULL), 'esperados', count(i.id))
                 FROM branches b LEFT JOIN conteo_inventario_items i ON i.conteo_id = v_c.id WHERE b.id = v_c.branch_id GROUP BY b.name),
    'puede_dirigir', conteo_puede_dirigir(v_c),
    'zonas', (
      WITH a AS MATERIALIZED (
        SELECT zona_id, count(DISTINCT item_id) n, max(contado_el) ultima FROM conteo_anotaciones
         WHERE conteo_id = p_conteo_id AND anulada_at IS NULL AND zona_id IS NOT NULL GROUP BY 1)
      SELECT coalesce(json_agg(json_build_object('id', z.id, 'nombre', z.nombre, 'orden', z.orden, 'estado', z.estado,
               'contados', coalesce(a.n, 0), 'esperados', NULL, 'ultima_at', a.ultima,
               'mia', EXISTS (SELECT 1 FROM conteo_zona_personas q WHERE q.zona_id = z.id AND q.employee_id = v_yo),
               'personas', (SELECT coalesce(json_agg(json_build_object('id', e.id, 'nombre', e.nombre_corto, 'photo_url', e.photo_url) ORDER BY q.created_at), '[]'::json)
                              FROM conteo_zona_personas q JOIN employees e ON e.id = q.employee_id WHERE q.zona_id = z.id))
             ORDER BY z.orden, z.id), '[]'::json)
        FROM conteo_zonas z LEFT JOIN a ON a.zona_id = z.id WHERE z.conteo_id = p_conteo_id));
END $$;

-- La lista completa: lo que no viene se quita, salvo que ya tenga algo contado.
CREATE FUNCTION public.conteo_zonas_guardar(p_conteo_id uuid, p_zonas jsonb) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_edit');
BEGIN
  IF NOT conteo_puede_dirigir(v_c) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  -- Uno a la vez, y que nadie lo finalice en medio.
  SELECT * INTO v_c FROM conteos_inventario WHERE id = p_conteo_id FOR NO KEY UPDATE;
  IF v_c.status NOT IN ('BORRADOR','EN_PROGRESO') THEN RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE'; END IF;
  IF jsonb_typeof(p_zonas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_zonas) > 60
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_zonas) z WHERE length(btrim(coalesce(z->>'nombre', ''))) NOT BETWEEN 1 AND 60) THEN RAISE EXCEPTION 'ZONA_INVALIDA'; END IF;
  IF (SELECT count(*) <> count(DISTINCT lower(btrim(z->>'nombre'))) FROM jsonb_array_elements(p_zonas) z) THEN RAISE EXCEPTION 'ZONA_REPETIDA'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_zonas) z WHERE z->>'id' IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM conteo_zonas o WHERE o.id = (z->>'id')::bigint AND o.conteo_id = p_conteo_id)) THEN RAISE EXCEPTION 'ZONA_DE_OTRO_CONTEO'; END IF;
  IF EXISTS (SELECT 1 FROM conteo_zonas o JOIN conteo_anotaciones a ON a.zona_id = o.id AND a.anulada_at IS NULL WHERE o.conteo_id = p_conteo_id
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_zonas) z WHERE (z->>'id')::bigint = o.id)) THEN RAISE EXCEPTION 'ZONA_CON_CAPTURAS'; END IF;

  DELETE FROM conteo_zonas o WHERE o.conteo_id = p_conteo_id
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_zonas) z WHERE (z->>'id')::bigint = o.id);
  -- Dos pasos: intercambiar dos nombres no choca con el índice.
  UPDATE conteo_zonas SET nombre = '#' || id WHERE conteo_id = p_conteo_id;
  UPDATE conteo_zonas o SET nombre = btrim(z.v->>'nombre'), orden = coalesce((z.v->>'orden')::int, z.n::int)
    FROM jsonb_array_elements(p_zonas) WITH ORDINALITY z(v, n) WHERE o.conteo_id = p_conteo_id AND (z.v->>'id')::bigint = o.id;
  INSERT INTO conteo_zonas (conteo_id, nombre, orden)
  SELECT p_conteo_id, btrim(z.v->>'nombre'), coalesce((z.v->>'orden')::int, z.n::int) FROM jsonb_array_elements(p_zonas) WITH ORDINALITY z(v, n) WHERE z.v->>'id' IS NULL;
  RETURN conteo_zonas_ver(p_conteo_id);
END $$;

-- Tomar una zona LISTA la vuelve a abrir («Seguir contando»).
CREATE FUNCTION public.conteo_zona_tomar(p_zona_id bigint) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_z conteo_zonas; v_c conteos_inventario; v_yo uuid := auth_employee_id();
BEGIN
  SELECT * INTO v_z FROM conteo_zonas WHERE id = p_zona_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ZONA_NO_ENCONTRADA'; END IF;
  PERFORM conteo_abrir_puerta(v_z.conteo_id, 'can_edit');
  SELECT * INTO v_c FROM conteos_inventario WHERE id = v_z.conteo_id FOR KEY SHARE;
  IF v_c.status NOT IN ('BORRADOR','EN_PROGRESO') THEN RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE'; END IF;
  UPDATE conteo_zonas SET estado = 'CONTANDO', terminada_por = NULL, terminada_at = NULL WHERE id = p_zona_id AND estado <> 'CONTANDO';
  INSERT INTO conteo_zona_personas (zona_id, employee_id) SELECT p_zona_id, v_yo WHERE v_yo IS NOT NULL ON CONFLICT DO NOTHING;
  RETURN json_build_object('ok', true, 'estado', 'CONTANDO', 'mensaje', NULL);
END $$;

CREATE FUNCTION public.conteo_zona_terminar(p_zona_id bigint) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_z conteo_zonas; v_c conteos_inventario; v_yo uuid := auth_employee_id();
BEGIN
  SELECT * INTO v_z FROM conteo_zonas WHERE id = p_zona_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ZONA_NO_ENCONTRADA'; END IF;
  PERFORM conteo_abrir_puerta(v_z.conteo_id, 'can_edit');
  SELECT * INTO v_c FROM conteos_inventario WHERE id = v_z.conteo_id FOR KEY SHARE;
  IF v_c.status NOT IN ('BORRADOR','EN_PROGRESO') THEN RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE'; END IF;
  IF NOT conteo_puede_dirigir(v_c) AND NOT EXISTS (SELECT 1 FROM conteo_zona_personas WHERE zona_id = p_zona_id AND employee_id = v_yo) THEN RAISE EXCEPTION 'ZONA_DE_OTRA_PERSONA'; END IF;
  UPDATE conteo_zonas SET estado = 'LISTA', terminada_por = v_yo, terminada_at = now() WHERE id = p_zona_id AND estado <> 'LISTA';
  RETURN json_build_object('ok', true, 'estado', 'LISTA', 'mensaje', NULL);
END $$;

-- Todo lo que hace falta para contar sin internet. En un conteo TOTAL va el
-- catálogo activo completo: se puede encontrar algo que el sistema no tiene.
CREATE FUNCTION public.conteo_descarga(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_edit');
BEGIN
  RETURN json_build_object('version', now(), 'modo', v_c.modo,
    'ubicaciones', (SELECT coalesce(json_agg(json_build_object('id', u.id, 'codigo', 'EST-' || u.id, 'zona', u.zona, 'nombre', u.nombre) ORDER BY u.orden, u.id), '[]'::json)
                      FROM sucursal_ubicaciones u WHERE u.branch_id = v_c.branch_id AND u.activa),
    'productos', (
      WITH it AS MATERIALIZED (
        SELECT i.erp_product_id pid, json_agg(json_build_object('item_id', i.id, 'presentacion', i.presentacion, 'lote', i.lote, 'vence', i.fecha_vencimiento, 'vencidos', i.is_vencidos) ORDER BY i.fecha_vencimiento NULLS LAST, i.id) lotes
          FROM conteo_inventario_items i WHERE i.conteo_id = p_conteo_id GROUP BY 1
      ), pres AS MATERIALIZED (
        SELECT x.pid, json_agg(json_build_object('nombre', x.tipo, 'factor', x.factor, 'codigo', NULL, 'precio', x.vineta) ORDER BY x.factor DESC) lista
          FROM (SELECT DISTINCT ON (pp.product_id, t.tipo) pp.product_id pid, t.tipo, pp.factor, pp.vineta
                  FROM product_precios pp JOIN presentaciones t ON t.id = pp.id_presentacion
                 WHERE pp.activo AND t.tipo IS NOT NULL AND pp.factor > 0 ORDER BY pp.product_id, t.tipo, pp.factor DESC, pp.id) x GROUP BY 1)
      SELECT coalesce(json_agg(json_build_object('id', p.id, 'nombre', p.nombre, 'foto', p.foto_url, 'laboratorio', l.nombre,
               'regulado', coalesce(p.regulado, false), 'perecedero', coalesce(p.perecedero, false),
               'codigos', CASE WHEN nullif(btrim(p.codigo_barras), '') IS NULL THEN '[]'::json ELSE json_build_array(btrim(p.codigo_barras)) END,
               'presentaciones', coalesce(pres.lista, '[]'::json), 'lotes', coalesce(it.lotes, '[]'::json)) ORDER BY p.nombre), '[]'::json)
        FROM products p LEFT JOIN it ON it.pid = p.id LEFT JOIN pres ON pres.pid = p.id LEFT JOIN laboratorios l ON l.id = p.laboratorio_id
       WHERE it.pid IS NOT NULL OR (v_c.scope_type = 'TOTAL' AND p.activo)));
END $$;

-- Lo último contado, también lo de otros: «Ya contaste 12».
CREATE FUNCTION public.conteo_anotaciones_ver(p_conteo_id uuid, p_zona_id bigint DEFAULT NULL, p_limite integer DEFAULT 50) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_view');
BEGIN
  RETURN (SELECT coalesce(json_agg(json_build_object('id', a.id, 'clave', a.clave, 'item_id', a.item_id, 'producto_id', i.erp_product_id, 'producto', p.nombre, 'foto', p.foto_url,
            'presentacion', i.presentacion, 'lote', i.lote, 'vence', i.fecha_vencimiento, 'vencidos', i.is_vencidos, 'cantidad', a.cantidad, 'precio', a.precio_impreso, 'precio_unidades', a.precio_unidades,
            'contado_por', CASE WHEN e.id IS NOT NULL THEN json_build_object('id', e.id, 'nombre', e.nombre_corto, 'photo_url', e.photo_url) END,
            'contado_el', a.contado_el, 'zona', z.nombre, 'zona_id', a.zona_id, 'ubicacion_id', a.ubicacion_id) ORDER BY a.contado_el DESC, a.id DESC), '[]'::json)
    FROM (SELECT * FROM conteo_anotaciones x WHERE x.conteo_id = v_c.id AND x.anulada_at IS NULL AND (p_zona_id IS NULL OR x.zona_id = p_zona_id)
           ORDER BY x.contado_el DESC, x.id DESC LIMIT least(greatest(coalesce(p_limite, 50), 1), 200)) a
    JOIN conteo_inventario_items i ON i.id = a.item_id JOIN products p ON p.id = i.erp_product_id
    LEFT JOIN employees e ON e.id = a.contado_por LEFT JOIN conteo_zonas z ON z.id = a.zona_id);
END $$;
CREATE INDEX conteo_anotaciones_recientes_idx ON public.conteo_anotaciones (conteo_id, contado_el DESC) WHERE anulada_at IS NULL;

-- La captura anterior escribe el total del renglón: no puede pisar lo que
-- varias personas sumaron. La nota sí se puede cambiar.
DO $mig$
DECLARE v text := pg_get_functiondef('public.guardar_conteo_item(uuid,integer,text,text)'::regprocedure);
  a text := $a$  IF v_conteo.fuente_sistema = 'HOJA' THEN$a$;
  n text := $n$  IF v_item.fisico_cantidad IS DISTINCT FROM p_fisico_cantidad
     AND EXISTS (SELECT 1 FROM public.conteo_anotaciones x WHERE x.item_id = p_item_id AND x.anulada_at IS NULL) THEN
    RAISE EXCEPTION 'CONTADO_POR_ZONAS';
  END IF;

$n$;
BEGIN
  IF position('CONTADO_POR_ZONAS' IN v) > 0 THEN RETURN; END IF;
  IF (length(v) - length(replace(v, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'guardar_conteo_item cambió'; END IF;
  EXECUTE replace(v, a, n || a);
END $mig$;

REVOKE EXECUTE ON FUNCTION public.conteo_abrir_puerta(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.conteo_zonas_ver(uuid), public.conteo_zonas_guardar(uuid, jsonb), public.conteo_zona_tomar(bigint), public.conteo_zona_terminar(bigint),
  public.conteo_descarga(uuid), public.conteo_anotaciones_ver(uuid, bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_zonas_ver(uuid), public.conteo_zonas_guardar(uuid, jsonb), public.conteo_zona_tomar(bigint), public.conteo_zona_terminar(bigint),
  public.conteo_descarga(uuid), public.conteo_anotaciones_ver(uuid, bigint, integer) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
