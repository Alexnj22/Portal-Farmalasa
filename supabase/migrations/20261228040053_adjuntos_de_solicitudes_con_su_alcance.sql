SET lock_timeout = '5s';

-- El adjunto de una solicitud personal lo abre su dueño, y los demás con el
-- mismo alcance con que ven la solicitud.
ALTER POLICY documents_select ON storage.objects USING ((bucket_id = 'documents') AND (
  ((name ~~ 'employees/%') AND (
    (split_part(name, '/', 2) = ((SELECT public.auth_employee_id()))::text)
    OR ((name !~~ 'employees/%/aguinaldo-%') AND (name !~~ 'employees/%/quincena25-%')
        AND (SELECT public.auth_has_module_permission('staff_detail', 'can_view'))
        AND (((SELECT public.auth_module_scope('staff_detail')) = 'ALL') OR EXISTS (
          SELECT 1 FROM public.employees e
           WHERE e.id::text = split_part(objects.name, '/', 2)
             AND e.branch_id = (SELECT public.auth_employee_branch_id()))))))
  OR ((name ~~ 'compartidos/%') AND ((SELECT public.auth_has_module_permission('staff_detail', 'can_view')) OR public.documento_compartido_conmigo(name)))
  OR ((name ~~ 'solicitudes/%') AND (
    (split_part(name, '/', 2) = ((SELECT public.auth_employee_id()))::text)
    OR ((SELECT public.auth_has_module_permission('requests_personales', 'can_view'))
        AND CASE (SELECT public.auth_module_scope('requests_personales'))
              WHEN 'ALL' THEN true
              WHEN 'MINE' THEN false
              ELSE EXISTS (SELECT 1 FROM public.employees e
                            WHERE e.id::text = split_part(objects.name, '/', 2)
                              AND e.branch_id = (SELECT public.auth_employee_branch_id()))
            END)))
  OR ((name ~~ 'branches/%') AND (SELECT public.auth_has_module_permission('branches', 'can_view'))
      AND (((SELECT public.auth_module_scope('branches')) = 'ALL') OR (split_part(name, '/', 2) = ((SELECT public.auth_employee_branch_id()))::text)))
  OR ((name ~~ 'practicantes/%') AND (SELECT public.auth_has_module_permission('staff_list', 'can_view')))
  OR ((name ~~ 'disability/%') AND ((SELECT public.auth_has_module_permission('requests_personales', 'can_view'))
      AND (SELECT public.auth_module_scope('requests_personales')) = 'ALL'))
  OR ((name !~~ 'employees/%') AND (name !~~ 'solicitudes/%') AND (name !~~ 'branches/%') AND (name !~~ 'practicantes/%')
      AND (name !~~ 'disability/%') AND (name !~~ 'capturas/%') AND (name !~~ 'compartidos/%')
      AND (SELECT public.auth_has_module_permission('staff_detail', 'can_view')))));
