-- `aguinaldo` en `permisos_restrictivos` (pedido de Revisión, 2026-12-18): los
-- disparadores de role_permissions dejan de darle el módulo a las cuentas de
-- pruebas, y el menú no se lo muestra. `aguinaldo_alcance()` ya las excluía;
-- esto quita la fila de raíz.
SET lock_timeout = '5s';

INSERT INTO public.permisos_restrictivos (module_key, motivo)
SELECT 'aguinaldo', 'Boletas de aguinaldo firmadas: las ven y cargan sólo los cargos que decidió el usuario (2026-12-18). Una cuenta de pruebas con ficha activa no está en la lista.'
 WHERE NOT EXISTS (SELECT 1 FROM public.permisos_restrictivos WHERE module_key = 'aguinaldo');

DELETE FROM public.role_permissions rp USING public.roles r
 WHERE rp.module_key = 'aguinaldo' AND r.id = rp.role_id AND r.es_cuenta_de_pruebas;
