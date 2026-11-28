-- El recuento ve la existencia de AHORA, y un producto recontado se reabre.
--
-- Pedido del usuario (2026-11-28), con ENSURE LÍQUIDO VAINILLA de Bodega: el
-- recuento decía +28 (32 en sistema, 60 contados) porque el lote 89900RR (30)
-- entró después del conteo y no era renglón: la existencia real es 62. Un
-- producto contado no recibe lotes nuevos mientras se cuenta (su conteo vale a
-- la hora en que se hizo, `sincronizar_conteo_en_vivo`), pero el recuento se
-- hace HOY: tiene que comparar contra todo lo que hay hoy.
--
-- 1. `conteo_recuento_lotes_nuevos`: con el conteo en revisión, crea el
--    renglón de cada lote vivo que el conteo no tiene (misma clave que el
--    alta en vivo). En un producto ya recontado entra en 0 y recontado (vacío
--    = 0: el producto está cerrado); si ese lote existe, se reabre el producto.
-- 2. `recontar_conteo_item`: al primer recuento de un producto, antes de poner
--    en 0 los otros lotes, trae los nuevos; y el 0 alcanza también al renglón
--    sin cantidad (antes sólo al contado).
-- 3. `reabrir_producto_recuento`: borra la marca de recontado del producto
--    (las cantidades quedan) para volver a recontarlo.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.conteo_recuento_lotes_nuevos(p_conteo_id uuid, p_erp_product_id integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_conteo public.conteos_inventario%ROWTYPE;
  v_suc int[];
  v_actor uuid := public.auth_employee_id();
  v_n int := 0;
BEGIN
  SELECT * INTO v_conteo FROM public.conteos_inventario WHERE id = p_conteo_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  IF v_conteo.status <> 'FINALIZADO' THEN
    RETURN jsonb_build_object('agregados', 0, 'motivo', 'NO_ESTA_EN_REVISION');
  END IF;
  IF NOT (public.auth_has_module_permission('conteo_inventario', 'can_approve')
          OR public.auth_has_module_permission('conteo_inventario_recontar', 'can_view')) THEN
    RAISE EXCEPTION 'SIN_PERMISO_RECUENTO';
  END IF;
  IF public.auth_module_scope('conteo_inventario') <> 'ALL' AND v_conteo.branch_id <> public.auth_employee_branch_id() THEN
    RAISE EXCEPTION 'FUERA_DE_ALCANCE';
  END IF;
  SELECT array_agg(erp_sucursal_id) INTO v_suc FROM public.erp_sucursal_map WHERE branch_id = v_conteo.branch_id;
  IF v_suc IS NULL THEN RETURN jsonb_build_object('agregados', 0, 'motivo', 'SUCURSAL_SIN_MAPEO_ERP'); END IF;

  WITH productos AS MATERIALIZED (
    SELECT erp_product_id, is_vencidos, bool_or(recontado_at IS NOT NULL) AS recontado
    FROM public.conteo_inventario_items
    WHERE conteo_id = p_conteo_id AND (p_erp_product_id IS NULL OR erp_product_id = p_erp_product_id)
    GROUP BY 1, 2
  ), existentes AS MATERIALIZED (
    SELECT erp_product_id, is_vencidos, COALESCE(grupo_key, '') AS gk, COALESCE(lote, '') AS lt,
           COALESCE(fecha_vencimiento::text, '') AS fv
    FROM public.conteo_inventario_items WHERE conteo_id = p_conteo_id
    UNION ALL
    SELECT erp_product_id, is_vencidos, COALESCE(grupo_key, ''), COALESCE(lote_sistema, ''),
           COALESCE(vence_sistema::text, '')
    FROM public.conteo_inventario_items WHERE conteo_id = p_conteo_id AND etiqueta_corregida
  ), vivos AS (
    SELECT s.erp_product_id, s.is_vencidos, s.gkey, s.g_lote, s.g_fecha,
           CASE WHEN count(*) = 1 THEN min(s.inv_id) END AS inv_id,
           CASE WHEN count(*) = 1 THEN min(s.sync_key) END AS sync_key,
           (array_agg(s.presentacion ORDER BY s.cantidad DESC, s.presentacion))[1] AS presentacion,
           (array_agg(s.detalle ORDER BY s.cantidad DESC, s.presentacion))[1] AS detalle,
           sum(s.cantidad)::int AS cantidad
    FROM (
      SELECT i.id AS inv_id, i.sync_key, i.erp_product_id, i.presentacion, i.detalle, i.cantidad, i.is_vencidos,
             CASE WHEN v_conteo.modo = 'SIMPLE' THEN NULL ELSE i.lote END AS g_lote,
             CASE WHEN v_conteo.modo = 'SIMPLE' THEN NULL ELSE i.fecha_vencimiento END AS g_fecha,
             COALESCE(g.grupo_key, 'P:' || upper(btrim(COALESCE(i.presentacion, '')))) AS gkey
      FROM public.inventory i
      JOIN productos p ON p.erp_product_id = i.erp_product_id AND p.is_vencidos = i.is_vencidos
      LEFT JOIN public.conteo_presentacion_grupo g
             ON g.product_id = i.erp_product_id AND g.pres_key = upper(btrim(COALESCE(i.presentacion, '')))
      WHERE i.erp_sucursal_id = ANY(v_suc)
    ) s
    WHERE NOT EXISTS (
      SELECT 1 FROM existentes t
      WHERE t.erp_product_id = s.erp_product_id AND t.is_vencidos = s.is_vencidos
        AND t.gk = COALESCE(s.gkey, '') AND t.lt = COALESCE(s.g_lote, '') AND t.fv = COALESCE(s.g_fecha::text, ''))
    GROUP BY s.erp_product_id, s.is_vencidos, s.gkey, s.g_lote, s.g_fecha
    HAVING sum(s.cantidad) > 0
  ), nuevos AS (
    INSERT INTO public.conteo_inventario_items (
      conteo_id, erp_product_id, source_inventory_id, source_sync_key, presentacion, detalle, lote,
      fecha_vencimiento, is_vencidos, sistema_cantidad, sistema_inicial, costo_unitario, grupo_key,
      fisico_cantidad, diferencia, estado_item, contado_por, contado_at, recontado_por, recontado_at)
    SELECT p_conteo_id, v.erp_product_id, v.inv_id, v.sync_key, v.presentacion, v.detalle, v.g_lote,
           v.g_fecha, v.is_vencidos, v.cantidad, v.cantidad,
           public.conteo_costo_unitario(v.erp_product_id, v.presentacion), v.gkey,
           CASE WHEN p.recontado THEN 0 END,
           CASE WHEN p.recontado THEN -v.cantidad END,
           CASE WHEN p.recontado THEN 'SIN_UBICAR' ELSE 'PENDIENTE' END,
           CASE WHEN p.recontado THEN v_actor END,
           CASE WHEN p.recontado THEN now() END,
           CASE WHEN p.recontado THEN v_actor END,
           CASE WHEN p.recontado THEN now() END
    FROM vivos v JOIN productos p ON p.erp_product_id = v.erp_product_id AND p.is_vencidos = v.is_vencidos
    RETURNING id, sistema_cantidad, fisico_cantidad
  ), bitacora AS (
    INSERT INTO public.conteo_inventario_item_history
      (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
    SELECT n.id, n.fisico_cantidad, n.sistema_cantidad,
           CASE WHEN n.fisico_cantidad IS NOT NULL THEN -n.sistema_cantidad END,
           CASE WHEN n.fisico_cantidad IS NOT NULL THEN 'SIN_UBICAR' ELSE 'PENDIENTE' END,
           CASE WHEN n.fisico_cantidad IS NOT NULL
                THEN 'Llegó después del conteo; el producto ya se recontó: cuenta como 0'
                ELSE 'Llegó después del conteo: entra al recuento' END,
           v_actor, 'ALTA_EN_VIVO'
    FROM nuevos n
    RETURNING 1
  )
  SELECT count(*)::int INTO v_n FROM bitacora;

  IF v_n > 0 THEN PERFORM public.recalcular_totales_conteo(p_conteo_id); END IF;
  RETURN jsonb_build_object('agregados', v_n);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.conteo_recuento_lotes_nuevos(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_recuento_lotes_nuevos(uuid, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reabrir_producto_recuento(p_conteo_id uuid, p_erp_product_id integer, p_is_vencidos boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_conteo public.conteos_inventario%ROWTYPE;
  v_actor uuid := public.auth_employee_id();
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

  WITH r AS (
    UPDATE public.conteo_inventario_items
    SET recontado_at = NULL, recontado_por = NULL
    WHERE conteo_id = p_conteo_id AND erp_product_id = p_erp_product_id
      AND is_vencidos = p_is_vencidos AND recontado_at IS NOT NULL
    RETURNING id, fisico_cantidad, sistema_cantidad, diferencia, estado_item
  ), h AS (
    INSERT INTO public.conteo_inventario_item_history
      (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
    SELECT r.id, r.fisico_cantidad, r.sistema_cantidad, r.diferencia, r.estado_item,
           'Producto reabierto para recontar', v_actor, 'RECUENTO'
    FROM r RETURNING 1
  )
  SELECT count(*)::int INTO v_n FROM h;

  -- Si entró un lote mientras tanto, que se vea al recontar.
  PERFORM public.conteo_recuento_lotes_nuevos(p_conteo_id, p_erp_product_id);
  RETURN jsonb_build_object('reabiertos', v_n);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.reabrir_producto_recuento(uuid, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reabrir_producto_recuento(uuid, integer, boolean) TO authenticated, service_role;

-- recontar_conteo_item, desde su definición VIVA.
DO $mig$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.recontar_conteo_item(uuid,integer,text)'::regprocedure);
  v_new := replace(v_def,
    E'  IF v_primero THEN\n    FOR v_otro IN',
    E'  IF v_primero THEN\n'
    || E'    -- Lo que entró después del conteo también es del producto (2026-11-28).\n'
    || E'    PERFORM public.conteo_recuento_lotes_nuevos(v_item.conteo_id, v_item.erp_product_id);\n'
    || E'    FOR v_otro IN');
  v_new := replace(v_new,
    E'        AND o.id <> p_item_id\n        AND o.fisico_cantidad IS NOT NULL\n',
    E'        AND o.id <> p_item_id\n');
  IF v_new = v_def OR position('conteo_recuento_lotes_nuevos' in v_new) = 0
     OR position('AND o.fisico_cantidad IS NOT NULL' in v_new) > 0 THEN
    RAISE EXCEPTION 'recontar_conteo_item: no se encontraron los puntos de entrada';
  END IF;
  EXECUTE v_new;
END
$mig$;
