SET lock_timeout = '5s';

-- Qué botones ve cada quien en el inventario inicial, con las MISMAS guardas
-- que usan las funciones que escriben: crear producto = `ficha-producto`
-- (productos_editar_datos), cambiar precio = `precios-catalogo`
-- (productos_editar_precios), dirigir (resolver, costos, cerrar, aprobar) =
-- `inventario_inicial_dirige()`. Hoy esos módulos los tienen los 4 cargos
-- admin y el jefe de compras; se decide por el módulo, no por una lista de ids.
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
    'puede_aprobar', public.inventario_inicial_dirige());
$$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_permisos(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_permisos(bigint) TO authenticated, service_role;
