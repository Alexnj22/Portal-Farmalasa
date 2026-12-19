-- Crear clientes: Dependiente (30), Jefe/a (19) y Subjefe/a de Sala (20),
-- Regente de Enfermería (23) y los 4 de administración (2, 3, 11, 13), más QA
-- (33). Decisión del usuario, 2026-12-19: «REGENTE NO. SOLO DEPENDEINTES,
-- JEFES - SUB JEFES, REGENTE DE ENFERMERIA, Y ADMIN.» Medido ese día: todos
-- lo tenían salvo Subjefe/a de Sala; nadie fuera de la lista lo tenía, así
-- que sólo se agrega una fila.
SET lock_timeout = '5s';

INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve, scope)
VALUES (20, 'clientes_crear', true, false, false, 'ALL')
ON CONFLICT (role_id, module_key) DO UPDATE
  SET can_view = true, scope = 'ALL', updated_at = now();