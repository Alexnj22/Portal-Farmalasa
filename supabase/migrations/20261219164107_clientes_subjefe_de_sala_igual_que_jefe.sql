-- Subjefe/a de Sala (20) ve la lista de clientes igual que el Jefe/a de Sala
-- (19): ver y editar, toda la red. Decisión del usuario, 2026-12-19, a «¿Le
-- damos al Subjefe de sala acceso a la lista de clientes, igual que al Jefe de
-- sala?»: «SI». Acompaña a clientes_crear (20261219163901).
SET lock_timeout = '5s';

UPDATE public.role_permissions AS s
   SET can_view = j.can_view, can_edit = j.can_edit, scope = j.scope, updated_at = now()
  FROM public.role_permissions j
 WHERE s.role_id = 20 AND s.module_key = 'clientes'
   AND j.role_id = 19 AND j.module_key = 'clientes';