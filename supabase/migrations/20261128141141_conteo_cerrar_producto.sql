-- «Cerrar producto»: los lotes vacíos de un producto contado quedan en 0 ya.
--
-- Pedido del usuario (2026-11-28). Con «vacío = 0» al finalizar, un producto
-- con 2 de 5 lotes contados seguía diciendo «Faltan 3» hasta el final, y la
-- existencia de esos 3 se leía al finalizar, horas después. Cerrarlo frente al
-- estante los pone en 0 con la existencia de ESE momento y el producto queda
-- completo. Misma escritura que el bloque «vacío = 0» de
-- `finalizar_conteo_inventario` (20261128134608), para un producto y un área.
--
-- Sólo con el conteo abierto y con al menos un lote contado. Devuelve sólo
-- cuántos y cuáles: en un conteo ciego la pantalla relee el producto y la
-- lectura decide qué se ve.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.cerrar_producto_conteo(p_conteo_id uuid, p_erp_product_id integer, p_is_vencidos boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_conteo public.conteos_inventario%ROWTYPE;
  v_actor uuid := public.auth_employee_id();
  v_ids uuid[];
BEGIN
  SELECT * INTO v_conteo FROM public.conteos_inventario WHERE id = p_conteo_id FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  IF v_conteo.status NOT IN ('BORRADOR','EN_PROGRESO') THEN
    RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE';
  END IF;
  IF NOT public.auth_has_module_permission('conteo_inventario', 'can_edit') THEN
    RAISE EXCEPTION 'SIN_PERMISO';
  END IF;
  IF public.auth_module_scope('conteo_inventario') != 'ALL' AND v_conteo.branch_id != public.auth_employee_branch_id() THEN
    RAISE EXCEPTION 'FUERA_DE_ALCANCE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.conteo_inventario_items
                 WHERE conteo_id = p_conteo_id AND erp_product_id = p_erp_product_id
                   AND is_vencidos = p_is_vencidos AND fisico_cantidad IS NOT NULL) THEN
    RAISE EXCEPTION 'PRODUCTO_SIN_CONTAR';
  END IF;

  WITH vacios AS (
    SELECT i.id, public.conteo_sistema_del_item(i.id) AS sis
    FROM public.conteo_inventario_items i
    WHERE i.conteo_id = p_conteo_id AND i.erp_product_id = p_erp_product_id
      AND i.is_vencidos = p_is_vencidos AND i.fisico_cantidad IS NULL
  ), puestos AS (
    UPDATE public.conteo_inventario_items t
    SET fisico_cantidad = 0,
        sistema_cantidad = v.sis,
        diferencia = -v.sis,
        estado_item = CASE WHEN v.sis > 0 THEN 'SIN_UBICAR' ELSE 'CONTADO' END,
        contado_por = v_actor,
        contado_at = now()
    FROM vacios v WHERE t.id = v.id
    RETURNING t.id, v.sis
  ), bitacora AS (
    INSERT INTO public.conteo_inventario_item_history
      (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
    SELECT p.id, 0, p.sis, -p.sis, CASE WHEN p.sis > 0 THEN 'SIN_UBICAR' ELSE 'CONTADO' END,
           'Producto cerrado: este lote cuenta como 0', v_actor, 'CAPTURA'
    FROM puestos p
    RETURNING item_id
  )
  SELECT coalesce(array_agg(item_id), '{}') INTO v_ids FROM bitacora;

  RETURN jsonb_build_object('cerrados', cardinality(v_ids), 'ids', to_jsonb(v_ids));
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.cerrar_producto_conteo(uuid, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cerrar_producto_conteo(uuid, integer, boolean) TO authenticated, service_role;
