SET lock_timeout = '5s';

-- Quién valida las reglas de dosis (decisión del usuario, 2026-12-15): además
-- de Médico Consultante (24) y Supervisor del Departamento Médico (22), los 4
-- de administración (2, 3, 11, 13) y quien tenga SU (el módulo `su_pin`, el
-- mismo criterio que get_kiosk_auth_code), como cargo principal o segundo.
-- Vale para todo lo que pasa por dosis_valida.
CREATE OR REPLACE FUNCTION public.dosis_valida(p_employee uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT EXISTS (SELECT 1 FROM public.employees e
                  WHERE e.id = p_employee AND e.status = 'ACTIVO'
                    AND (e.role_id IN (24, 22, 2, 3, 11, 13) OR e.secondary_role_id IN (24, 22, 2, 3, 11, 13)
                         OR EXISTS (SELECT 1 FROM public.role_permissions rp
                                     WHERE rp.module_key = 'su_pin' AND rp.can_view
                                       AND rp.role_id IN (e.role_id, e.secondary_role_id))));
$$;
