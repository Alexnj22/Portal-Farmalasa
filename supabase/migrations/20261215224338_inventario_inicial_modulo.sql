SET lock_timeout = '5s';

-- Módulo `inventario_inicial`: abre la ruta del inventario inicial de una
-- sucursal. Lo que cada quien ve y hace adentro lo deciden las funciones
-- (dirige = productos_editar_datos; cuenta = estar en el equipo), no este módulo.
-- Cargos: los que dirigen (2, 3, 11, 12, 13, 33) y los que cuentan:
-- Dependiente de Farmacia (30) y Auxiliar de Bodega (15). Decisión del usuario.
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve)
SELECT r, 'inventario_inicial', true, false, false
FROM unnest(ARRAY[2, 3, 11, 12, 13, 33, 30, 15]::int[]) r
WHERE EXISTS (SELECT 1 FROM public.roles WHERE id = r)
ON CONFLICT (role_id, module_key) DO UPDATE SET can_view = true, updated_at = now()
  WHERE NOT public.role_permissions.can_view;
