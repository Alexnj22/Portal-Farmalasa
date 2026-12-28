SET lock_timeout = '5s';

-- El plan de vacaciones lo cambia quien lo administra. La persona lo lee igual
-- que siempre; para mover sus fechas, pide un cambio.
ALTER POLICY vacation_plans_update ON public.vacation_plans
  USING ((SELECT public.auth_has_module_permission('vacation_plan', 'can_edit'))
         AND ((SELECT public.auth_module_scope('vacation_plan')) = 'ALL'
              OR branch_id = (SELECT public.auth_employee_branch_id())))
  WITH CHECK ((SELECT public.auth_has_module_permission('vacation_plan', 'can_edit'))
         AND ((SELECT public.auth_module_scope('vacation_plan')) = 'ALL'
              OR branch_id = (SELECT public.auth_employee_branch_id())));
