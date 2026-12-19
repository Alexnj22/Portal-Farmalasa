-- Aguinaldo, Quincena 25 y planilla: SÓLO Talento Humano (11), Supervisor/a
-- de Ventas (13) y Gerente General (2). Decisión del usuario, 2026-12-19:
-- «SI. DE HECHO, QUITA EL PERMISO APRA TODOS DE AGUINALDO, PLANILLA Y QUINCENA
-- Y DEJALO SOLO A TALENTO HUMANO, SUPERVISION Y GERENCIA». QA (33) no se toca
-- («de pruebas tiene todo»).
--
-- Planilla (payroll y payroll_descargar): se le da al Gerente General (2).
--
-- Pierden el aguinaldo y la Q25: Administrador (3), Jefe/a de Sala (19) y
-- Subjefe/a de Sala (20) — 9 personas al 2026-12-19 (1 + 6 + 2 con Subjefe
-- como cargo secundario).
--
-- Además:
--  · `aguinaldo_alcance` ya no da acceso con alcance «su sucursal»: aunque una
--    fila con BRANCH vuelva a aparecer, no ve nada. Todas las funciones de
--    boletas (esperado, Q25, lista, guardar, el lector y el archivo) pasan por ahí.
--  · `documents_select` abría `employees/<id>/aguinaldo-*` y `quincena25-*` a
--    quien ve el expediente de esa persona (staff_detail, también un jefe de
--    su sucursal): las policies se suman, así que esas rutas salen de ahí y las
--    decide sólo `documents_select_boleta_aguinaldo`. La persona sigue viendo
--    su propia boleta.
SET lock_timeout = '5s';

DELETE FROM public.role_permissions
 WHERE module_key = 'aguinaldo' AND role_id NOT IN (2, 11, 13, 33);
-- Planilla y su descarga también al Gerente General (2): «SI, HAZLO.»
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve, scope)
VALUES (2, 'payroll', true, true, false, 'ALL'), (2, 'payroll_descargar', true, true, false, 'ALL')
ON CONFLICT (role_id, module_key) DO UPDATE
  SET can_view = true, can_edit = true, scope = 'ALL', updated_at = now();
DELETE FROM public.role_permissions
 WHERE module_key IN ('payroll', 'payroll_descargar') AND role_id NOT IN (2, 11, 13, 33);

CREATE OR REPLACE FUNCTION public.aguinaldo_alcance(OUT puede_cargar boolean, OUT ve_todas boolean, OUT sala bigint)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ver   boolean;
  v_scope text;
BEGIN
  puede_cargar := false; ve_todas := false; sala := NULL;
  IF NOT coalesce(public.auth_no_bloqueado(), false) OR public.auth_employee_id() IS NULL THEN RETURN; END IF;
  -- Las cuentas de pruebas reciben TODO módulo nuevo con editar y ALL
  -- (`trg_dar_todo_a_las_cuentas_de_pruebas`). Aquí no: el usuario dijo quién
  -- ve las boletas, y una cuenta de pruebas con ficha activa no está en la lista.
  IF EXISTS (SELECT 1 FROM public.roles r
              WHERE r.id IN (public.auth_employee_role_id(), public.auth_employee_secondary_role_id())
                AND r.es_cuenta_de_pruebas) THEN RETURN; END IF;
  -- Sólo quien ve TODA la red (2026-12-19): «su sucursal» ya no da acceso.
  v_scope := public.auth_module_scope('aguinaldo');
  IF v_scope IS DISTINCT FROM 'ALL' THEN RETURN; END IF;
  puede_cargar := coalesce(public.auth_has_module_permission('aguinaldo', 'can_edit'), false);
  v_ver := puede_cargar OR coalesce(public.auth_has_module_permission('aguinaldo', 'can_view'), false);
  IF NOT v_ver THEN puede_cargar := false; RETURN; END IF;
  ve_todas := true;
END $function$;

-- `documents_select`, partida de la definición viva: sólo cambia que la rama
-- de staff_detail ya no alcanza las boletas de aguinaldo ni de Q25.
DROP POLICY IF EXISTS documents_select ON storage.objects;
CREATE POLICY documents_select ON storage.objects FOR SELECT TO authenticated
  USING ((bucket_id = 'documents'::text) AND (((name ~~ 'employees/%'::text) AND ((split_part(name, '/'::text, 2) = (( SELECT auth_employee_id() AS auth_employee_id))::text) OR ((name !~~ 'employees/%/aguinaldo-%'::text) AND (name !~~ 'employees/%/quincena25-%'::text) AND ( SELECT auth_has_module_permission('staff_detail'::text, 'can_view'::text) AS auth_has_module_permission) AND ((( SELECT auth_module_scope('staff_detail'::text) AS auth_module_scope) = 'ALL'::text) OR (EXISTS ( SELECT 1
   FROM employees e
  WHERE (((e.id)::text = split_part(objects.name, '/'::text, 2)) AND (e.branch_id = ( SELECT auth_employee_branch_id() AS auth_employee_branch_id))))))))) OR ((name ~~ 'compartidos/%'::text) AND (( SELECT auth_has_module_permission('staff_detail'::text, 'can_view'::text) AS auth_has_module_permission) OR (EXISTS ( SELECT 1
   FROM employees e
  WHERE ((e.id = ( SELECT auth_employee_id() AS auth_employee_id)) AND (POSITION((objects.name) IN ((e.employee_documents)::text)) > 0)))))) OR ((name ~~ 'solicitudes/%'::text) AND ((split_part(name, '/'::text, 2) = (( SELECT auth_employee_id() AS auth_employee_id))::text) OR ( SELECT auth_has_module_permission('requests_personales'::text, 'can_view'::text) AS auth_has_module_permission))) OR ((name ~~ 'branches/%'::text) AND ( SELECT auth_has_module_permission('branches'::text, 'can_view'::text) AS auth_has_module_permission) AND ((( SELECT auth_module_scope('branches'::text) AS auth_module_scope) = 'ALL'::text) OR (split_part(name, '/'::text, 2) = (( SELECT auth_employee_branch_id() AS auth_employee_branch_id))::text))) OR ((name ~~ 'practicantes/%'::text) AND ( SELECT auth_has_module_permission('staff_list'::text, 'can_view'::text) AS auth_has_module_permission)) OR ((name ~~ 'disability/%'::text) AND ( SELECT auth_has_module_permission('requests_personales'::text, 'can_view'::text) AS auth_has_module_permission)) OR ((name !~~ 'employees/%'::text) AND (name !~~ 'solicitudes/%'::text) AND (name !~~ 'branches/%'::text) AND (name !~~ 'practicantes/%'::text) AND (name !~~ 'disability/%'::text) AND (name !~~ 'capturas/%'::text) AND (name !~~ 'compartidos/%'::text) AND ( SELECT auth_has_module_permission('staff_detail'::text, 'can_view'::text) AS auth_has_module_permission))));