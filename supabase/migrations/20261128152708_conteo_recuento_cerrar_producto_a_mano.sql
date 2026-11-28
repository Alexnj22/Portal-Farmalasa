-- Recuento: el producto se cierra a mano, no al recontar el primer lote.
--
-- Pedido del usuario (2026-11-28), con PEDIASURE de Bodega: «solo me dejó
-- poner en un lote cantidad, al querer poner 2 en el otro quedó bloqueado… un
-- botón que diga cerrar producto así yo lo cierro y puedo manipular sus lotes».
-- El primer recuento ponía en 0 los otros lotes y los marcaba recontados (y la
-- pantalla los bloquea): no quedaba cómo anotar el segundo lote.
--
-- 1. `recontar_conteo_item` ya no toca los otros lotes. Sólo, al primer
--    recuento del producto, trae los lotes que entraron después del conteo
--    (pendientes, para que se cuenten) y avisa `releer`.
-- 2. `conteo_recuento_lotes_nuevos`: el lote nuevo entra en 0 sólo si el
--    producto ya está CERRADO (todos sus renglones recontados); si está
--    abierto, entra pendiente.
-- 3. `cerrar_producto_recuento`: lo no recontado del producto pasa a 0 con la
--    existencia de ahora y queda recontado. Lo usa también la aprobación.
-- 4. `aprobar_conteo_inventario`: un producto recontado a medias se cierra
--    solo al aprobar (vacío = 0), para que su primer conteo no se cuele.

SET lock_timeout = '5s';

-- ── 3. Cerrar (núcleo sin chequeos, para la aprobación) ─────────────────────
CREATE OR REPLACE FUNCTION public._conteo_cerrar_recuento(p_conteo_id uuid, p_erp_product_id integer, p_is_vencidos boolean, p_nota text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_actor uuid := public.auth_employee_id();
  v_n int;
BEGIN
  WITH abiertos AS (
    -- Productos (por área) con algo recontado y algo sin recontar.
    SELECT erp_product_id, is_vencidos
    FROM public.conteo_inventario_items
    WHERE conteo_id = p_conteo_id
      AND (p_erp_product_id IS NULL OR (erp_product_id = p_erp_product_id AND is_vencidos = p_is_vencidos))
    GROUP BY 1, 2
    HAVING bool_or(recontado_at IS NOT NULL) AND NOT bool_and(recontado_at IS NOT NULL)
  ), vacios AS (
    SELECT i.id, i.fisico_cantidad, public.conteo_sistema_del_item(i.id) AS sis
    FROM public.conteo_inventario_items i
    JOIN abiertos a ON a.erp_product_id = i.erp_product_id AND a.is_vencidos = i.is_vencidos
    WHERE i.conteo_id = p_conteo_id AND i.recontado_at IS NULL
  ), puestos AS (
    UPDATE public.conteo_inventario_items t
    SET fisico_primer_conteo = COALESCE(t.fisico_primer_conteo, t.fisico_cantidad),
        fisico_cantidad = 0,
        sistema_cantidad = v.sis,
        diferencia = -v.sis,
        estado_item = CASE WHEN v.sis > 0 THEN 'SIN_UBICAR' ELSE 'CONTADO' END,
        recontado_por = v_actor,
        recontado_at = now()
    FROM vacios v WHERE t.id = v.id
    RETURNING t.id, v.sis
  ), h AS (
    INSERT INTO public.conteo_inventario_item_history
      (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
    SELECT p.id, 0, p.sis, -p.sis, CASE WHEN p.sis > 0 THEN 'SIN_UBICAR' ELSE 'CONTADO' END,
           p_nota, v_actor, 'RECUENTO'
    FROM puestos p RETURNING 1
  )
  SELECT count(*)::int INTO v_n FROM h;
  RETURN v_n;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public._conteo_cerrar_recuento(uuid, integer, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._conteo_cerrar_recuento(uuid, integer, boolean, text) TO service_role;

CREATE OR REPLACE FUNCTION public.cerrar_producto_recuento(p_conteo_id uuid, p_erp_product_id integer, p_is_vencidos boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_conteo public.conteos_inventario%ROWTYPE;
  v_n int;
BEGIN
  SELECT * INTO v_conteo FROM public.conteos_inventario WHERE id = p_conteo_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  IF v_conteo.status <> 'FINALIZADO' THEN RAISE EXCEPTION 'CONTEO_NO_ESTA_EN_REVISION'; END IF;
  IF NOT (public.auth_has_module_permission('conteo_inventario', 'can_approve')
          OR public.auth_has_module_permission('conteo_inventario_recontar', 'can_view')) THEN
    RAISE EXCEPTION 'SIN_PERMISO_RECUENTO';
  END IF;
  IF public.auth_module_scope('conteo_inventario') <> 'ALL' AND v_conteo.branch_id <> public.auth_employee_branch_id() THEN
    RAISE EXCEPTION 'FUERA_DE_ALCANCE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.conteo_inventario_items
                 WHERE conteo_id = p_conteo_id AND erp_product_id = p_erp_product_id
                   AND is_vencidos = p_is_vencidos AND recontado_at IS NOT NULL) THEN
    RAISE EXCEPTION 'PRODUCTO_SIN_RECONTAR';
  END IF;

  -- Lo que entró después del conteo también se cierra (entra pendiente y pasa a 0).
  PERFORM public.conteo_recuento_lotes_nuevos(p_conteo_id, p_erp_product_id);
  v_n := public._conteo_cerrar_recuento(p_conteo_id, p_erp_product_id, p_is_vencidos,
                                        'Vacío al cerrar el producto en el recuento: cuenta como 0');
  PERFORM public.recalcular_totales_conteo(p_conteo_id);
  RETURN jsonb_build_object('cerrados', v_n);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.cerrar_producto_recuento(uuid, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cerrar_producto_recuento(uuid, integer, boolean) TO authenticated, service_role;

DO $mig$
DECLARE v_def text; v_new text;
BEGIN
  -- ── 2. Lote nuevo: en 0 sólo si el producto ya está cerrado ──────────────
  v_def := pg_get_functiondef('public.conteo_recuento_lotes_nuevos(uuid,integer)'::regprocedure);
  v_new := replace(v_def,
    E'bool_or(recontado_at IS NOT NULL) AS recontado',
    E'bool_and(recontado_at IS NOT NULL) AS recontado');
  IF v_new = v_def THEN RAISE EXCEPTION 'conteo_recuento_lotes_nuevos: no se encontró «recontado»'; END IF;
  EXECUTE v_new;

  -- ── 1. Recontar ya no pone en 0 los otros lotes ──────────────────────────
  v_def := pg_get_functiondef('public.recontar_conteo_item(uuid,integer,text)'::regprocedure);
  v_new := regexp_replace(v_def,
    E'  IF v_primero THEN\\n.*?\\n  END IF;\\n\\n  PERFORM public.recalcular_totales_conteo',
    E'  -- El producto lo cierra quien recuenta (`cerrar_producto_recuento`):\n'
    || E'  -- acá sólo se traen, al primer recuento, los lotes que entraron después.\n'
    || E'  IF v_primero THEN\n'
    || E'    v_releer := coalesce((public.conteo_recuento_lotes_nuevos(v_item.conteo_id, v_item.erp_product_id)->>''agregados'')::int, 0) > 0;\n'
    || E'  END IF;\n\n'
    || E'  PERFORM public.recalcular_totales_conteo', 's');
  v_new := replace(v_new, E'  v_en_cero jsonb := ''[]''::jsonb;\n', E'  v_en_cero jsonb := ''[]''::jsonb;\n  v_releer boolean := false;\n');
  v_new := replace(v_new, E'    ''en_cero'', v_en_cero\n', E'    ''en_cero'', v_en_cero,\n    ''releer'', v_releer\n');
  IF v_new = v_def OR position('v_releer :=' in v_new) = 0 OR position('''releer''' in v_new) = 0
     OR position('Vacío en el recuento' in v_new) > 0 THEN
    RAISE EXCEPTION 'recontar_conteo_item: no se encontraron los puntos de entrada';
  END IF;
  EXECUTE v_new;

  -- ── 4. Aprobar: lo recontado a medias se cierra solo ─────────────────────
  v_def := pg_get_functiondef('public.aprobar_conteo_inventario(uuid,text)'::regprocedure);
  v_new := replace(v_def,
    E'  UPDATE public.conteos_inventario\n  SET status = ''CERRADO''',
    E'  -- Un producto recontado a medias se cierra (vacío = 0) antes de aprobar\n'
    || E'  -- (2026-11-28): su primer conteo no puede colarse en el ajuste.\n'
    || E'  IF public._conteo_cerrar_recuento(p_conteo_id, NULL, NULL,\n'
    || E'       ''Vacío en el recuento, cerrado al aprobar: cuenta como 0'') > 0 THEN\n'
    || E'    PERFORM public.recalcular_totales_conteo(p_conteo_id);\n'
    || E'  END IF;\n\n'
    || E'  UPDATE public.conteos_inventario\n  SET status = ''CERRADO''');
  IF v_new = v_def THEN RAISE EXCEPTION 'aprobar_conteo_inventario: no se encontró el UPDATE'; END IF;
  EXECUTE v_new;
END
$mig$;
