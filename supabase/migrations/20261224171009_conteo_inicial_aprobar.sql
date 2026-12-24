SET lock_timeout = '5s';

-- Conteo por zonas, parte 5 (2026-12-22): aprobar el inventario inicial de una
-- sucursal. Genera un conteo ya aprobado, con lo contado y sus precios, y entra
-- por el mismo camino que cualquier conteo.
INSERT INTO public.conteo_motivos (clave, nombre, para, orden, activo) VALUES ('INVENTARIO_INICIAL', 'Inventario inicial', 'SOBRA', 99, false) ON CONFLICT DO NOTHING;

CREATE FUNCTION public.inventario_inicial_aprobar(p_id bigint, p_nota text DEFAULT NULL) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v inventario_inicial; v_yo uuid := auth_employee_id(); v_conteo uuid; v_n int; v_mal int;
BEGIN
  -- Dirigir el inventario no es aprobarlo: aprueba quien aprueba conteos.
  IF NOT inventario_inicial_dirige() OR NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_approve'), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT * INTO v FROM inventario_inicial WHERE id = p_id FOR UPDATE;
  IF v.estado = 'APROBADO' THEN RETURN json_build_object('ok', true, 'conteo_id', v.conteo_id, 'repetido', true); END IF;
  IF v.estado IS DISTINCT FROM 'CERRADO' THEN RAISE EXCEPTION 'INVENTARIO_SIN_CERRAR'; END IF;
  IF v_yo = v.cerrado_por THEN RAISE EXCEPTION 'APROBADOR_ES_QUIEN_FINALIZO'; END IF;
  IF EXISTS (SELECT 1 FROM inventario_inicial_lineas l WHERE l.inventario_id = p_id AND l.anulada_at IS NULL AND l.contado_por = v_yo) THEN RAISE EXCEPTION 'APROBADOR_CONTO'; END IF;
  IF NOT EXISTS (SELECT 1 FROM inventario_inicial_lineas l WHERE l.inventario_id = p_id AND l.anulada_at IS NULL) THEN RAISE EXCEPTION 'INVENTARIO_VACIO'; END IF;
  IF v.branch_id IS NULL OR NOT EXISTS (SELECT 1 FROM erp_sucursal_map m WHERE m.branch_id = v.branch_id) THEN RAISE EXCEPTION 'SUCURSAL_SIN_PREPARAR'; END IF;
  -- Es el primero: si la sucursal ya tiene existencia o un conteo abierto, se sumaría dos veces.
  IF EXISTS (SELECT 1 FROM inventory i JOIN erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id WHERE m.branch_id = v.branch_id AND i.cantidad > 0) THEN RAISE EXCEPTION 'SUCURSAL_CON_EXISTENCIA'; END IF;
  IF EXISTS (SELECT 1 FROM conteos_inventario c WHERE c.branch_id = v.branch_id AND (c.status <> 'CERRADO' OR c.caja_estado = 'EN_COLA')) THEN RAISE EXCEPTION 'CONTEO_POR_APLICAR_EN_SUCURSAL'; END IF;

  INSERT INTO conteos_inventario (branch_id, created_by, created_at, scope_type, scope_filter, incluye_vencidos, status, finalizado_por, finalizado_at, modo, fuente_sistema, aplica_en_caja, total_pendientes, pendientes_como_cero, notas)
  VALUES (v.branch_id, v.abierto_por, v.created_at, 'TOTAL', jsonb_build_object('inventario_inicial', p_id), false, 'FINALIZADO', v.cerrado_por, v.cerrado_at, 'LOTE', 'VIVO', true, 0, false, 'Inventario inicial')
  RETURNING id INTO v_conteo;

  WITH g AS MATERIALIZED (
    SELECT gen_random_uuid() item, l.product_id pid, l.factor f, coalesce(l.lote, 'GENERICO') lote, l.vence, min(l.presentacion) pres, sum(l.cantidad)::int n, max(l.created_at) cuando,
           (array_agg(l.contado_por ORDER BY l.created_at DESC))[1] quien
      FROM inventario_inicial_lineas l WHERE l.inventario_id = p_id AND l.anulada_at IS NULL GROUP BY 2, 3, 4, 5
  ), i AS (
    INSERT INTO conteo_inventario_items (id, conteo_id, erp_product_id, presentacion, detalle, lote, fecha_vencimiento, is_vencidos, sistema_cantidad, sistema_inicial, fisico_cantidad, diferencia, estado_item,
                                         contado_por, contado_at, es_agregado_manual, grupo_key, costo_unitario, motivo, motivo_por, motivo_at)
    SELECT g.item, v_conteo, g.pid, g.pres, '1x' || g.f, g.lote, g.vence, false, 0, 0, g.n, g.n, 'CONTADO', g.quien, g.cuando, true, 'F' || g.f,
           coalesce(conteo_costo_unitario(g.pid, g.pres), (SELECT c.costo_nuestro * g.f FROM inventario_inicial_costos c WHERE c.inventario_id = p_id AND c.product_id = g.pid)), 'INVENTARIO_INICIAL', v_yo, now()
      FROM g RETURNING id
  )
  INSERT INTO conteo_anotaciones (clave, conteo_id, item_id, cantidad, precio_impreso, precio_unidades, vencido, contado_por, contado_el)
  SELECT l.clave, v_conteo, g.item, l.cantidad, l.vineta, CASE WHEN l.vineta IS NOT NULL THEN l.factor END,
         coalesce(l.vence < date_trunc('month', now() AT TIME ZONE 'America/El_Salvador')::date, false), l.contado_por, l.created_at
    FROM inventario_inicial_lineas l JOIN g ON g.pid = l.product_id AND g.f = l.factor AND g.lote = coalesce(l.lote, 'GENERICO') AND g.vence IS NOT DISTINCT FROM l.vence
   WHERE l.inventario_id = p_id AND l.anulada_at IS NULL AND (SELECT count(*) FROM i) > 0;

  SELECT count(*) INTO v_mal FROM conteo_caja_problemas_de(v_conteo) q WHERE q.bloquea;
  IF v_mal > 0 THEN RAISE EXCEPTION 'AJUSTE_CON_PRODUCTOS_POR_RESOLVER: %', v_mal; END IF;
  PERFORM recalcular_totales_conteo(v_conteo);
  PERFORM conteo_guardar_lo_aprendido(v_conteo);
  UPDATE conteos_inventario SET status = 'CERRADO', aprobado_por = v_yo, aprobado_at = now(), nota_aprobacion = p_nota WHERE id = v_conteo;
  v_n := conteo_caja_encolar(v_conteo);
  UPDATE inventario_inicial SET estado = 'APROBADO', aprobado_por = v_yo, aprobado_at = now(), conteo_id = v_conteo WHERE id = p_id;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (v_yo, 'INVENTARIO_INICIAL_APROBADO', p_id::text, jsonb_build_object('conteo_id', v_conteo, 'productos', v_n), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'conteo_id', v_conteo, 'productos', v_n);
END $$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_aprobar(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_aprobar(bigint, text) TO authenticated, service_role;
-- El botón de aprobar sale con la misma regla.
DO $m$
DECLARE v text := pg_get_functiondef('public.inventario_inicial_permisos(bigint)'::regprocedure); a text := $a$'puede_aprobar', public.inventario_inicial_dirige(),$a$;
BEGIN
  IF (length(v) - length(replace(v, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'inventario_inicial_permisos cambió'; END IF;
  EXECUTE replace(v, a, $b$'puede_aprobar', public.inventario_inicial_dirige() AND coalesce(public.auth_has_module_permission('conteo_inventario', 'can_approve'), false),$b$);
END $m$;
NOTIFY pgrst, 'reload schema';
