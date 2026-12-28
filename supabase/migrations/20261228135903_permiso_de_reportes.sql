-- El permiso de la pantalla «Reportes», para los cargos de administración.
-- Quién lee cada archivo lo sigue decidiendo puede_ver_reportes_privados().
SET lock_timeout = '5s';

INSERT INTO public.role_permissions (role_id, module_key, can_view)
SELECT r.id, 'reportes_privados', true FROM public.roles r
 WHERE r.name = ANY (public.cargos_de_administracion())
   AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.module_key = 'reportes_privados');
