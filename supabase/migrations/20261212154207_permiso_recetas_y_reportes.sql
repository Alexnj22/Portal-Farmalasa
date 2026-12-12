SET lock_timeout = '5s';
-- Ola de la venta (9 y 12): el módulo «Recetas y reportes» (`recetas_y_reportes`,
-- ruta /recetas-y-reportes) lo ve TODO cargo: cada quien ve sus solicitudes de
-- receta y sus reportes de error de producto. Nadie recibe can_edit: responder
-- lo deciden `receta_atiende` y `producto_error_atiende` en la base, por cargo.
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve)
SELECT r.id, 'recetas_y_reportes', true, false, false
  FROM public.roles r
 WHERE NOT EXISTS (SELECT 1 FROM public.role_permissions y WHERE y.role_id = r.id AND y.module_key = 'recetas_y_reportes');
