SET lock_timeout = '5s';

-- Leer la tabla de empleados exige ser alguien del personal (revisión del
-- 2026-12-17). La policy de SELECT dejaba ver a todo `authenticated`, y las
-- columnas sensibles (salud, dirección, teléfono, contactos de emergencia)
-- tienen GRANT por columna para `authenticated`: cualquier sesión SIN ficha
-- —hoy 8 cuentas viejas del personal, ninguna activa desde mayo— las leía
-- directo de /rest/v1/employees. `employees_safe` es security_invoker y hereda
-- la misma regla. `(SELECT …)` para que se evalúe una vez y no por fila.
ALTER POLICY employees_select ON public.employees
  USING (
    (SELECT public.auth_employee_id()) IS NOT NULL
    AND (
      (NOT (COALESCE((SELECT r.is_su FROM public.roles r WHERE r.id = employees.role_id), false)
            AND tipo_ficha = 'tecnica'))
      OR id = (SELECT public.auth_employee_id())
    )
  );
