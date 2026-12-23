SET lock_timeout = '5s';

DO $h$ BEGIN
  IF md5(pg_get_viewdef('public.employees_safe'::regclass, true)) <> '3bd243b226fc6f517ee1dd695d4d29d1'
     AND to_regprocedure('public.empleados_datos_personales()') IS NULL THEN
    RAISE EXCEPTION 'employees_safe cambió desde que se leyó: rehacer este archivo';
  END IF;
  IF md5(pg_get_functiondef('public.regrant_employees_columns'::regproc)) <> '7f34b10ee400f4cadadcce2f2e877b53'
     AND to_regprocedure('public.empleados_datos_personales()') IS NULL THEN
    RAISE EXCEPTION 'regrant_employees_columns cambió desde que se leyó: rehacer este archivo';
  END IF;
END $h$;

-- Lo personal de cada ficha, en un solo lugar: completo para quien tiene permiso
-- en Personal, lo propio para cada quien, y nada para el resto. El cumpleaños
-- (día y mes) sí es de todos.
CREATE OR REPLACE FUNCTION public.empleados_datos_personales()
RETURNS TABLE (
  id uuid,
  phone text,
  address text,
  birth_date date,
  gender text,
  blood_type text,
  marital_status text,
  emergency_contact_name text,
  emergency_contact_phone text,
  contract_type text,
  weekly_contracted_hours integer,
  department text,
  municipality text,
  education_level text,
  profession text,
  contract_end_date date,
  email text,
  afp_institution text,
  account_type text,
  education_grade_completed text,
  education_specialty text,
  is_studying boolean,
  study_start_date date,
  study_duration_years numeric(3,1),
  extra_phones text[],
  extra_addresses jsonb,
  additional_skills jsonb,
  has_maestria boolean,
  maestria_title text,
  maestria_is_studying boolean,
  maestria_study_start_date date,
  maestria_study_duration_years numeric,
  economic_dependents jsonb,
  emergency_contact_relationship text,
  emergency_contact_extra_phones text[],
  contract_start_date date,
  has_motorcycle boolean,
  has_car boolean,
  has_motorcycle_license boolean,
  has_car_license boolean,
  has_srs_accreditation boolean,
  srs_accreditation_expiry date,
  nationality text,
  contract_temporal_legal_basis text,
  contract_temporal_reason text,
  employee_documents jsonb,
  alt_identity_document_type text,
  nursing_license_number text,
  pharmacist_license_number text,
  has_disability boolean,
  disability_type text,
  disability_grade text,
  disability_has_certification boolean,
  chronic_conditions jsonb,
  periodo_pago text,
  herramientas_entregadas jsonb,
  contrato_lugar_celebracion text,
  contrato_fecha_celebracion date,
  lugar_nacimiento text,
  distrito text,
  emergency_contacts jsonb,
  isss_estado text,
  afp_estado text,
  medico_license_number text,
  contador_license_number text,
  tiene_acreditacion_dependiente boolean,
  forma_estipulacion_salario text,
  medio_pago text,
  lugar_pago text,
  mtps_remitido_fecha date,
  contrato_prorrogas jsonb,
  extra_emails text[],
  acreditaciones jsonb,
  carne_dependiente_url text,
  carne_dependiente_vence date,
  cumple_mes_dia text)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 60
SET search_path = public, extensions AS $function$
  WITH ctx AS MATERIALIZED (
         SELECT auth_has_module_permission('staff_list'::text, 'can_view'::text) OR auth_has_module_permission('staff_detail'::text, 'can_view'::text) OR auth_has_module_permission('datos_personales'::text, 'can_view'::text) AS ver_personal,
            auth_employee_id() AS mi_id
        )
 SELECT employees.id,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.phone END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.address END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.birth_date END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.gender END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.blood_type END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.marital_status END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.emergency_contact_name END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.emergency_contact_phone END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contract_type END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.weekly_contracted_hours END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.department END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.municipality END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.education_level END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.profession END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contract_end_date END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.email END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.afp_institution END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.account_type END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.education_grade_completed END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.education_specialty END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.is_studying END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.study_start_date END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.study_duration_years END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.extra_phones END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.extra_addresses END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.additional_skills END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.has_maestria END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.maestria_title END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.maestria_is_studying END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.maestria_study_start_date END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.maestria_study_duration_years END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.economic_dependents END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.emergency_contact_relationship END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.emergency_contact_extra_phones END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contract_start_date END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.has_motorcycle END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.has_car END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.has_motorcycle_license END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.has_car_license END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.has_srs_accreditation END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.srs_accreditation_expiry END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.nationality END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contract_temporal_legal_basis END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contract_temporal_reason END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.employee_documents END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.alt_identity_document_type END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.nursing_license_number END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.pharmacist_license_number END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.has_disability END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.disability_type END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.disability_grade END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.disability_has_certification END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.chronic_conditions END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.periodo_pago END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.herramientas_entregadas END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contrato_lugar_celebracion END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contrato_fecha_celebracion END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.lugar_nacimiento END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.distrito END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.emergency_contacts END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.isss_estado END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.afp_estado END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.medico_license_number END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contador_license_number END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.tiene_acreditacion_dependiente END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.forma_estipulacion_salario END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.medio_pago END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.lugar_pago END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.mtps_remitido_fecha END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.contrato_prorrogas END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.extra_emails END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.acreditaciones END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.carne_dependiente_url END,
    CASE WHEN c.ver_personal OR employees.id = c.mi_id THEN employees.carne_dependiente_vence END,
    to_char(employees.birth_date::timestamp without time zone, 'MM-DD'::text)
   FROM public.employees
     CROSS JOIN ctx c
  WHERE ((( SELECT auth_employee_id() AS auth_employee_id) IS NOT NULL) AND ((NOT (COALESCE(( SELECT r.is_su
   FROM roles r
  WHERE (r.id = employees.role_id)), false) AND (tipo_ficha = 'tecnica'::text))) OR (id = ( SELECT auth_employee_id() AS auth_employee_id))))
    AND ( SELECT auth_no_bloqueado() AS auth_no_bloqueado);
$function$;
REVOKE EXECUTE ON FUNCTION public.empleados_datos_personales() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.empleados_datos_personales() TO authenticated, service_role;

-- ¿Este archivo compartido está en mi ficha?
CREATE OR REPLACE FUNCTION public.documento_compartido_conmigo(p_ruta text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $function$
  SELECT EXISTS (SELECT 1 FROM public.employees e
                  WHERE e.id = (SELECT auth_employee_id()) AND position(p_ruta IN e.employee_documents::text) > 0);
$function$;
REVOKE EXECUTE ON FUNCTION public.documento_compartido_conmigo(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.documento_compartido_conmigo(text) TO authenticated, service_role;

ALTER POLICY documents_select ON storage.objects USING (((bucket_id = 'documents'::text) AND (((name ~~ 'employees/%'::text) AND ((split_part(name, '/'::text, 2) = (( SELECT auth_employee_id() AS auth_employee_id))::text) OR ((name !~~ 'employees/%/aguinaldo-%'::text) AND (name !~~ 'employees/%/quincena25-%'::text) AND ( SELECT auth_has_module_permission('staff_detail'::text, 'can_view'::text) AS auth_has_module_permission) AND ((( SELECT auth_module_scope('staff_detail'::text) AS auth_module_scope) = 'ALL'::text) OR (EXISTS ( SELECT 1
   FROM employees e
  WHERE (((e.id)::text = split_part(objects.name, '/'::text, 2)) AND (e.branch_id = ( SELECT auth_employee_branch_id() AS auth_employee_branch_id))))))))) OR ((name ~~ 'compartidos/%'::text) AND (( SELECT auth_has_module_permission('staff_detail'::text, 'can_view'::text) AS auth_has_module_permission) OR public.documento_compartido_conmigo(objects.name))) OR ((name ~~ 'solicitudes/%'::text) AND ((split_part(name, '/'::text, 2) = (( SELECT auth_employee_id() AS auth_employee_id))::text) OR ( SELECT auth_has_module_permission('requests_personales'::text, 'can_view'::text) AS auth_has_module_permission))) OR ((name ~~ 'branches/%'::text) AND ( SELECT auth_has_module_permission('branches'::text, 'can_view'::text) AS auth_has_module_permission) AND ((( SELECT auth_module_scope('branches'::text) AS auth_module_scope) = 'ALL'::text) OR (split_part(name, '/'::text, 2) = (( SELECT auth_employee_branch_id() AS auth_employee_branch_id))::text))) OR ((name ~~ 'practicantes/%'::text) AND ( SELECT auth_has_module_permission('staff_list'::text, 'can_view'::text) AS auth_has_module_permission)) OR ((name ~~ 'disability/%'::text) AND ( SELECT auth_has_module_permission('requests_personales'::text, 'can_view'::text) AS auth_has_module_permission)) OR ((name !~~ 'employees/%'::text) AND (name !~~ 'solicitudes/%'::text) AND (name !~~ 'branches/%'::text) AND (name !~~ 'practicantes/%'::text) AND (name !~~ 'disability/%'::text) AND (name !~~ 'capturas/%'::text) AND (name !~~ 'compartidos/%'::text) AND ( SELECT auth_has_module_permission('staff_detail'::text, 'can_view'::text) AS auth_has_module_permission)))));

CREATE OR REPLACE FUNCTION public.regrant_employees_columns()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    -- Lo que una pantalla muestra de OTRA persona. Lo personal no va aquí: sale
    -- de empleados_datos_personales(). Una columna nueva se pone en uno de los dos.
    v_abiertas text[] := ARRAY[
      'id', 'branch_id', 'shift_id', 'photo_url', 'status', 'hire_date',
      'weekly_schedule', 'exceptions', 'created_at', 'role_id', 'secondary_role_id', 'username',
      'first_names', 'last_names', 'name', 'hours_owed', 'blocked_until', 'blocked_reason',
      'blocked_at', 'blocked_by', 'suplente_id', 'carne_pendiente', 'tipo_ficha', 'nombre_preferido',
      'apellido_preferido', 'nombre_elegido_el', 'nombre_corto'];
    -- Mientras queden pestañas y apps con la versión anterior. Las quita el paso 2.
    v_transicion text[] := ARRAY['email', 'education_level', 'employee_documents'];
    v_cols text; v_n integer; v_sin text;
BEGIN
    SELECT string_agg(v.column_name, ', ' ORDER BY v.ordinal_position) INTO v_sin
      FROM information_schema.columns v
      JOIN information_schema.columns t ON t.table_schema = 'public' AND t.table_name = 'employees' AND t.column_name = v.column_name
     WHERE v.table_schema = 'public' AND v.table_name = 'employees_safe'
       AND NOT v.column_name = ANY (v_abiertas)
       AND NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
                          AND p.proname = 'empleados_datos_personales' AND v.column_name = ANY (p.proargnames));
    IF v_sin IS NOT NULL THEN
        RAISE EXCEPTION 'employees_safe publica columnas sin decidir si son personales: %. Agrégalas a regrant_employees_columns o a empleados_datos_personales.', v_sin;
    END IF;

    SELECT string_agg(quote_ident(t.column_name), ', ' ORDER BY t.ordinal_position), count(*)
      INTO v_cols, v_n
      FROM information_schema.columns t
     WHERE t.table_schema = 'public' AND t.table_name = 'employees'
       AND t.column_name = ANY (v_abiertas || v_transicion);
    IF v_cols IS NULL THEN
        RAISE EXCEPTION 'No quedó ninguna columna de employees por publicar: no se revoca nada';
    END IF;

    EXECUTE 'REVOKE SELECT ON public.employees FROM anon, authenticated';
    EXECUTE format('GRANT SELECT (%s) ON public.employees TO authenticated', v_cols);
    RETURN format('%s columnas legibles', v_n);
END;
$function$;

CREATE OR REPLACE FUNCTION public.regrant_al_cambiar_employees_safe()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    r RECORD;
BEGIN
    FOR r IN SELECT * FROM pg_event_trigger_ddl_commands() LOOP
        IF r.object_identity = 'public.employees_safe' THEN
            -- Si falla, NO deja pasar: una columna publicada sin decidir si es
            -- personal deja la vista entera sin poder leerse.
            PERFORM public.regrant_employees_columns();
            RETURN;
        END IF;
    END LOOP;
END;
$function$;

CREATE OR REPLACE VIEW public.employee_timeline WITH (security_invoker = true) AS
 SELECT e.id AS employee_id,
    'HIRE'::text AS event_type,
    'Contratación'::text AS category,
    e.hire_date AS event_date,
    NULL::date AS event_end_date,
    jsonb_build_object('branch_id', e.branch_id, 'role_id', e.role_id, 'contract_type', p.contract_type) AS metadata,
    NULL::text AS note,
    e.hire_date::timestamp with time zone AS created_at
   FROM employees e
     LEFT JOIN public.empleados_datos_personales() p ON p.id = e.id
  WHERE e.hire_date IS NOT NULL
UNION ALL
 SELECT ev.employee_id,
    ev.type AS event_type,
        CASE ev.type
            WHEN 'VACATION'::text THEN 'Vacaciones'::text
            WHEN 'DISABILITY'::text THEN 'Incapacidad'::text
            WHEN 'PERMIT'::text THEN 'Permiso'::text
            WHEN 'SUPPORT'::text THEN 'Apoyo sucursal'::text
            WHEN 'VACATION_RECALL'::text THEN 'Regreso anticipado'::text
            WHEN 'INDUCTION'::text THEN 'Inducción'::text
            ELSE ev.type
        END AS category,
    ev.date AS event_date,
        CASE
            WHEN (ev.metadata ->> 'endDate'::text) IS NOT NULL THEN (ev.metadata ->> 'endDate'::text)::date
            ELSE ev.date
        END AS event_end_date,
    ev.metadata,
    ev.note,
    ev.created_at
   FROM employee_events ev
UNION ALL
 SELECT al.target_id::uuid AS employee_id,
    al.action AS event_type,
        CASE al.action
            WHEN 'EMPLEADO_ASIGNADO'::text THEN 'Asignación'::text
            WHEN 'EMPLEADO_RELEVADO'::text THEN 'Relevo de jefatura'::text
            WHEN 'EMPLEADO_DESVINCULADO_SUCURSAL'::text THEN 'Desvinculación de sucursal'::text
            WHEN 'PROMOTION'::text THEN 'Ascenso / Cambio de cargo'::text
            WHEN 'REASSIGNMENT'::text THEN 'Traslado'::text
            WHEN 'UNASSIGNED'::text THEN 'Desvinculado'::text
            ELSE 'Movimiento'::text
        END AS category,
    al.created_at::date AS event_date,
    NULL::date AS event_end_date,
    al.details AS metadata,
    al.details ->> 'note'::text AS note,
    al.created_at
   FROM audit_logs al
  WHERE (al.action = ANY (ARRAY['EMPLEADO_ASIGNADO'::text, 'EMPLEADO_RELEVADO'::text, 'EMPLEADO_DESVINCULADO_SUCURSAL'::text, 'PROMOTION'::text, 'REASSIGNMENT'::text, 'UNASSIGNED'::text])) AND al.target_id IS NOT NULL AND al.target_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text
UNION ALL
 SELECT er.employee_id,
    'ROSTER_PUBLISHED'::text AS event_type,
    'Horario publicado'::text AS category,
    er.week_start_date AS event_date,
    er.week_start_date + 6 AS event_end_date,
    jsonb_build_object('week_start', er.week_start_date, 'schedule', er.schedule_data) AS metadata,
    NULL::text AS note,
    er.updated_at AS created_at
   FROM employee_rosters er
  WHERE er.status = 'PUBLISHED'::text;

CREATE OR REPLACE VIEW public.employees_safe WITH (security_invoker = true) AS
 SELECT e.id,
    e.branch_id,
    e.shift_id,
    e.photo_url,
    p.phone,
    p.address,
    p.birth_date,
    e.status,
    e.hire_date,
    e.weekly_schedule,
    e.exceptions,
    e.created_at,
    e.role_id,
    e.secondary_role_id,
    e.username,
    e.first_names,
    e.last_names,
    p.gender,
    p.blood_type,
    p.marital_status,
    p.emergency_contact_name,
    p.emergency_contact_phone,
    p.contract_type,
    p.weekly_contracted_hours,
    p.department,
    p.municipality,
    p.education_level,
    p.profession,
    p.contract_end_date,
    e.name,
        CASE
            WHEN rg.rango >= 4 THEN 'ADMIN'::text
            WHEN rg.rango = 3 THEN 'SUPERVISOR'::text
            WHEN rg.rango >= 1 THEN 'JEFE'::text
            ELSE 'EMPLEADO'::text
        END AS system_role,
    p.email,
    e.hours_owed,
    p.afp_institution,
    p.account_type,
    p.education_grade_completed,
    p.education_specialty,
    p.is_studying,
    p.study_start_date,
    p.study_duration_years::numeric(3,1) AS study_duration_years,
    p.extra_phones,
    p.extra_addresses,
    p.additional_skills,
    p.has_maestria,
    p.maestria_title,
    p.maestria_is_studying,
    p.maestria_study_start_date,
    p.maestria_study_duration_years,
    p.economic_dependents,
    p.emergency_contact_relationship,
    p.emergency_contact_extra_phones,
    p.contract_start_date,
    p.has_motorcycle,
    p.has_car,
    p.has_motorcycle_license,
    p.has_car_license,
    p.has_srs_accreditation,
    p.srs_accreditation_expiry,
    p.nationality,
    p.contract_temporal_legal_basis,
    p.contract_temporal_reason,
    p.employee_documents,
    p.alt_identity_document_type,
    p.nursing_license_number,
    p.pharmacist_license_number,
    p.has_disability,
    p.disability_type,
    p.disability_grade,
    p.disability_has_certification,
    p.chronic_conditions,
    e.blocked_until,
    e.blocked_reason,
    e.blocked_at,
    e.blocked_by,
    e.suplente_id,
    e.carne_pendiente,
    p.periodo_pago,
    p.herramientas_entregadas,
    p.contrato_lugar_celebracion,
    p.contrato_fecha_celebracion,
    p.lugar_nacimiento,
    p.distrito,
    p.emergency_contacts,
    p.isss_estado,
    p.afp_estado,
    p.medico_license_number,
    p.contador_license_number,
    p.tiene_acreditacion_dependiente,
    e.tipo_ficha,
    p.forma_estipulacion_salario,
    p.medio_pago,
    p.lugar_pago,
    p.mtps_remitido_fecha,
    p.contrato_prorrogas,
    p.extra_emails,
    p.acreditaciones,
    p.carne_dependiente_url,
    rg.rango,
    e.nombre_preferido,
    e.apellido_preferido,
    e.nombre_elegido_el,
    e.nombre_corto,
    p.cumple_mes_dia AS cumple_mes_dia,
    p.carne_dependiente_vence
   FROM employees e
     LEFT JOIN public.empleados_datos_personales() p ON p.id = e.id
     CROSS JOIN LATERAL ( SELECT rango_de_empleado(e.id) AS rango
         OFFSET 0) rg;

SELECT public.regrant_employees_columns();
NOTIFY pgrst, 'reload schema';
