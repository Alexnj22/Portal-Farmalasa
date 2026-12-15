SET lock_timeout = '5s';

-- El permiso `preventa` de los cargos de sala (19 Jefe/a de Sala, 20
-- Subjefe/a, 23 Regente de Enfermería, 30 Dependiente) se dio a mano en Roles
-- y permisos de producción, así que ninguna migración lo llevaba al entorno de
-- pruebas: ahí el jefe recibía «Acceso denegado» en el Mostrador. Esta deja la
-- historia igual a prod (decisión del usuario, 2026-12-15). En prod no hace
-- nada: las filas ya existen.
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve, scope)
SELECT r.id, 'preventa', true, true, false, 'BRANCH'
  FROM public.roles r
 WHERE r.id IN (19, 20, 23, 30)
   AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.module_key = 'preventa');
