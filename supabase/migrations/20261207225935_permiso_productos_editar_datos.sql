SET lock_timeout = '5s';
-- Crear productos y cambiar sus datos (nombre, laboratorio, presentaciones,
-- códigos…): los mismos cargos que cambian precios (decisión del usuario,
-- 2026-12-07). Ver docs/PLAN-FICHA-DE-PRODUCTO-2026-12-07.md.
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit)
SELECT x.role_id, 'productos_editar_datos', true, true
FROM public.role_permissions x
WHERE x.module_key = 'productos_editar_precios' AND x.can_edit
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions y WHERE y.role_id = x.role_id AND y.module_key = 'productos_editar_datos');
