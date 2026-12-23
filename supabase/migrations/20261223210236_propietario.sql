-- El propietario (usuario, 2026-12-23: «jose rutilio es el dueno, asi que, no se
-- le da»): no lleva aguinaldo, Quincena 25, vacaciones ni liquidación, y no
-- entra en la planilla mientras no se encienda («no lo agregues, si lo agregamos
-- posteriormente te aviso»). Son dos datos de su ficha, nunca el nombre ni el
-- cargo. Este archivo NO marca a nadie. Va después del 6.
SET lock_timeout = '5s';

-- Si alguien cambió lo que se reemplaza, se detiene: hay que rehacer el archivo.
DO $g$
DECLARE v text;
BEGIN
  SELECT string_agg(n, ', ') INTO v
    FROM (VALUES ('aguinaldo_esperado','8a070cf998d7f141858a177d29a88799'),('quincena25_esperado','4085b0084738246aa8b9265ca4fd5de8'),('boletas_aguinaldo','5cda8a233d6f45be91ae582722e4ef24')) x(n, huella)
   WHERE (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.proname = n AND p.pronamespace = 'public'::regnamespace) IS DISTINCT FROM huella;
  IF v IS NOT NULL THEN RAISE EXCEPTION 'Cambió desde que se leyó: %', v; END IF;
END $g$;

-- ── Los dos datos de la ficha ─────────────────────────────────────────────
-- «IF NOT EXISTS» porque DESHACER_7 deja las columnas: así se puede volver a poner.
ALTER TABLE public.employees
  DROP CONSTRAINT IF EXISTS employees_fuera_de_planilla_solo_propietario,
  ADD COLUMN IF NOT EXISTS es_propietario boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sale_en_planilla boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT employees_fuera_de_planilla_solo_propietario CHECK (sale_en_planilla OR es_propietario);
COMMENT ON COLUMN public.employees.es_propietario IS 'Es el dueño: no lleva aguinaldo, Quincena 25, vacaciones ni liquidación. Se marca con marcar_propietario().';
COMMENT ON COLUMN public.employees.sale_en_planilla IS 'false = no entra en la quincena. Sólo puede apagarse en un propietario.';

-- Las dos son de lectura abierta (las pantallas de Vacaciones y Nómina las
-- necesitan). Se parte de lo que haya HOY en la base: otro cambio toca lo mismo.
DO $v$
DECLARE v_def text; v_vista text; k text := E'\n   FROM ((employees e';
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = 'employees_safe' AND c.column_name = 'es_propietario') THEN
    RETURN;
  END IF;
  v_def := pg_get_functiondef('public.regrant_employees_columns'::regproc);
  IF (length(v_def) - length(replace(v_def, '''nombre_corto''', ''))) <> length('''nombre_corto''') THEN
    RAISE EXCEPTION 'regrant_employees_columns no tiene la forma esperada';
  END IF;
  EXECUTE replace(v_def, '''nombre_corto''', '''nombre_corto'', ''es_propietario'', ''sale_en_planilla''');
  v_vista := pg_get_viewdef('public.employees_safe'::regclass);
  IF (length(v_vista) - length(replace(v_vista, k, ''))) <> length(k) THEN
    RAISE EXCEPTION 'employees_safe no tiene la forma esperada';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.employees_safe WITH (security_invoker = true) AS '
       || replace(v_vista, k, E',\n    e.es_propietario,\n    e.sale_en_planilla' || k);
  PERFORM public.regrant_employees_columns();
END $v$;

-- ── Marcarlo: el permiso de Salarios, y queda en la bitácora ──────────────
CREATE FUNCTION public.marcar_propietario(p_empleado uuid, p_propietario boolean, p_en_planilla boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_antes record; v_plan boolean;
BEGIN
  IF p_empleado IS NULL OR p_propietario IS NULL OR p_en_planilla IS NULL THEN
    RAISE EXCEPTION 'Faltan datos.' USING ERRCODE = '22023';
  END IF;
  SELECT e.branch_id, e.es_propietario, e.sale_en_planilla INTO v_antes FROM public.employees e WHERE e.id = p_empleado FOR UPDATE;
  -- Mismo aviso si no existe que si no es de su alcance: no se dice cuál fue.
  IF NOT FOUND OR NOT coalesce((SELECT public.auth_can_edit_any(ARRAY['staff_salary'])), false)
     OR NOT coalesce((SELECT public.auth_module_scope('staff_salary')) = 'ALL'
                     OR v_antes.branch_id = (SELECT public.auth_employee_branch_id()), false) THEN
    RAISE EXCEPTION 'No tienes permiso para cambiar esto.' USING ERRCODE = '42501';
  END IF;
  -- Quien no es propietario siempre sale en la planilla.
  v_plan := NOT p_propietario OR p_en_planilla;
  IF v_antes.es_propietario IS DISTINCT FROM p_propietario OR v_antes.sale_en_planilla IS DISTINCT FROM v_plan THEN
    UPDATE public.employees SET es_propietario = p_propietario, sale_en_planilla = v_plan WHERE id = p_empleado;
    PERFORM public.registrar_bitacora('MARCAR_PROPIETARIO', p_empleado::text,
      jsonb_build_object('antes', jsonb_build_object('es_propietario', v_antes.es_propietario, 'sale_en_planilla', v_antes.sale_en_planilla),
                         'despues', jsonb_build_object('es_propietario', p_propietario, 'sale_en_planilla', v_plan)),
      'ADMIN_PANEL', 'WARNING', v_antes.branch_id::text);
  END IF;
  RETURN json_build_object('es_propietario', p_propietario, 'sale_en_planilla', v_plan);
END $function$;
REVOKE EXECUTE ON FUNCTION public.marcar_propietario(uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marcar_propietario(uuid, boolean, boolean) TO authenticated, service_role;

-- ── Lo que la base impide, aunque la pantalla sea vieja ───────────────────
CREATE FUNCTION public.vacaciones_solo_a_quien_le_tocan()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v record;
BEGIN
  SELECT e.contract_type, e.es_propietario INTO v FROM public.employees e WHERE e.id = NEW.employee_id;
  IF public.regimen_de_pago(v.contract_type) = 'SERVICIOS' THEN
    RAISE EXCEPTION '%', public.sin_prestacion_por_servicios()->>'motivo' USING ERRCODE = 'P0001';
  ELSIF v.es_propietario THEN
    RAISE EXCEPTION 'Propietario: no lleva vacaciones' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.vacaciones_solo_a_quien_le_tocan() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_vacaciones_solo_a_quien_le_tocan BEFORE INSERT ON public.vacation_plans
  FOR EACH ROW EXECUTE FUNCTION public.vacaciones_solo_a_quien_le_tocan();

-- Aquí NO se lanza: la quincena entra en una sola escritura, después de borrar
-- el borrador, y un error dejaría a todos sin su fila. Se omite sólo la suya.
CREATE FUNCTION public.planilla_sin_quien_no_sale()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.employees e WHERE e.id = NEW.employee_id AND NOT e.sale_en_planilla) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.planilla_sin_quien_no_sale() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_planilla_sin_quien_no_sale BEFORE INSERT ON public.payroll_entries
  FOR EACH ROW EXECUTE FUNCTION public.planilla_sin_quien_no_sale();

-- ── Aguinaldo y Quincena 25 ───────────────────────────────────────────────
CREATE FUNCTION public.sin_prestacion_por_propietario(p_que text)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$ SELECT jsonb_build_object('no_lleva', true, 'monto', NULL, 'motivo', 'Propietario: no lleva ' || p_que) $function$;
REVOKE EXECUTE ON FUNCTION public.sin_prestacion_por_propietario(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sin_prestacion_por_propietario(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.aguinaldo_esperado(p_anio integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_cargar boolean; v_todas boolean; v_sala bigint;
  -- El salario sólo con el permiso de Salario (usuario, 2026-12-18: «solo
  -- quien tiene permiso de salario»). Sin él quedan monto, días, rango y
  -- antigüedad.
  v_salario boolean := (SELECT public.auth_has_module_permission('staff_salary', 'can_view'));
  v_ocultar text[] := ARRAY['salario_mensual', 'salario_diario', 'salario_diario_exacto'];
  -- El documento del finiquito sólo a quien puede abrirlo (Revisión, 2026-12-18).
  v_detalle boolean := (SELECT public.auth_has_module_permission('staff_detail', 'can_view'));
  v_corte  date := make_date(p_anio, 12, 12);
  v_antes  date := make_date(p_anio - 1, 12, 12);
BEGIN
  SELECT a.puede_cargar, a.ve_todas, a.sala INTO v_cargar, v_todas, v_sala FROM public.aguinaldo_alcance() a;
  IF NOT (v_todas OR v_sala IS NOT NULL) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN json_build_object(
    'anio', p_anio, 'corte', v_corte,
    'ley', public.aguinaldo_ley(),
    've_salario', v_salario,
    'alcance', CASE WHEN v_todas THEN 'red' ELSE 'sucursal' END,
    'branch_id', CASE WHEN v_todas THEN NULL ELSE v_sala END,
    -- De dónde sale cada dato, para verificarlo.
    'fuentes', json_build_object(
      'salario_mensual', 'employees.base_salary (vigente hoy; Art. 199 ord. 1.º: el de la fecha de pago)',
      'fecha_ingreso', 'employees.hire_date',
      'inicio_de_contrato', 'employees.contract_start_date (sólo para comparar)',
      'cargo', 'roles.name por employees.role_id',
      'sucursal', 'branches.name por employees.branch_id',
      'forma_de_salario', 'employees.forma_estipulacion_salario',
      'salidas', 'employee_events tipo TERMINATION vigente (terminationReason, hasFiniquito) y el finiquito confirmado en finiquitos'),
    'extras', json_build_object('disponible', false,
      'motivo', 'El portal no tiene planillas ni marcaciones de junio a noviembre: el promedio de extras sale de la boleta.'),
    'filas', (SELECT coalesce(json_agg(x ORDER BY x.sucursal NULLS LAST, x.nombre), '[]'::json) FROM (
      SELECT e.id employee_id, coalesce(nullif(btrim(concat_ws(' ', e.first_names, e.last_names)), ''), e.name) nombre,
             e.nombre_corto, e.code codigo, e.dui, r.name cargo, e.branch_id, b.name sucursal,
             e.hire_date fecha_ingreso, e.contract_start_date inicio_de_contrato, e.forma_estipulacion_salario forma_de_salario,
             -- La boleta usa el ingreso (hire_date). Si el contrato dice otra
             -- fecha, la pantalla lo avisa; el cálculo no cambia.
             (e.contract_start_date IS NOT NULL AND e.contract_start_date IS DISTINCT FROM e.hire_date) ingreso_y_contrato_distintos,
             CASE WHEN public.regimen_de_pago(e.contract_type) = 'SERVICIOS' THEN public.sin_prestacion_por_servicios()
             WHEN e.es_propietario THEN public.sin_prestacion_por_propietario('aguinaldo')
             ELSE (public.aguinaldo_calculo(e.base_salary, e.hire_date, v_corte)
               - CASE WHEN v_salario THEN ARRAY[]::text[] ELSE v_ocultar END)
               -- Un motivo propio (sin salario, sin ingreso) no se pisa; la forma de
               -- salario ausente NO es «otra forma»: se dice tal cual (Diseño, 2026-12-18).
               || CASE WHEN public.aguinaldo_calculo(e.base_salary, e.hire_date, v_corte)->>'motivo' IS NOT NULL THEN '{}'::jsonb
                       WHEN e.forma_estipulacion_salario IS NULL
                       THEN jsonb_build_object('motivo', 'sin forma de salario registrada')
                       WHEN e.forma_estipulacion_salario <> 'TIEMPO'
                       THEN jsonb_build_object('motivo', 'salario no estipulado por tiempo: el Art. 199 ord. 2.º pide el promedio de 6 meses')
                       ELSE '{}'::jsonb END END calculo,
             NULL::json extras,
             (SELECT a.monto FROM public.aguinaldo_pagos a
               WHERE a.concepto = 'aguinaldo' AND a.anio = p_anio AND a.employee_id = e.id AND a.reemplazado_el IS NULL) boleta_monto
        FROM public.employees e
        LEFT JOIN public.roles r ON r.id = e.role_id
        LEFT JOIN public.branches b ON b.id = e.branch_id
       WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
         AND e.id IN (SELECT public.aguinaldo_empleados_visibles())) x),
    -- Quien salió en el año con FINIQUITO cobró el aguinaldo proporcional ahí
    -- (Art. 202 CT; Art. 9 de la Ley de renuncia voluntaria). El dato es el
    -- finiquito, no la estimación que arma la pantalla de baja
    -- (`liquidacionEstimada`): el usuario, 2026-12-18, «lo tienen en el
    -- finiquito, de ahi se debe tomar el dato». El finiquito vive como
    -- documento del evento (`employee_documents.event_id`); su desglose lo lee
    -- `leer-finiquito` y lo confirma una persona en `finiquitos`.
    -- Quien salió SIN finiquito no va acá: va en `salieron_sin_aguinaldo`.
    -- Sólo para quien ve toda la red (la sala de quien salió ya no está en su ficha).
    'salieron', (SELECT coalesce(json_agg(json_build_object(
                   'employee_id', s.employee_id, 'nombre_corto', s.nombre_corto, 'codigo', s.codigo,
                   'fecha_ingreso', s.hire_date, 'fecha_baja', s.fecha_baja, 'motivo_baja', s.motivo_baja,
                   'por_servicios', (SELECT public.regimen_de_pago(x.contract_type) = 'SERVICIOS' FROM public.employees x WHERE x.id = s.employee_id),
                   'fecha_ingreso_posterior_a_baja', s.hire_date > s.fecha_baja,
                   -- El aguinaldo es el del finiquito CONFIRMADO por una persona
                   -- (`finiquitos`), nunca lo leído ni la estimación de la baja.
                   'aguinaldo_monto', s.aguinaldo, 'aguinaldo_fuente', 'finiquito',
                   'aguinaldo_estado', CASE WHEN s.confirmado_at IS NOT NULL THEN 'confirmado'
                                            WHEN json_array_length(s.documentos) > 0 THEN 'sin_confirmar'
                                            ELSE 'sin_documento' END,
                   'cuadra_con_acordado', CASE WHEN s.total IS NOT NULL AND s.monto_acordado IS NOT NULL
                                               THEN abs(s.total - s.monto_acordado) < 0.01 END,
                   'confirmado_por_nombre', s.confirmado_por_nombre, 'confirmado_at', s.confirmado_at,
                   'finiquito', CASE WHEN v_detalle THEN s.documentos END)
                   ORDER BY s.fecha_baja), '[]'::json)
                   FROM public.aguinaldo_salidas(v_antes, v_corte) s WHERE v_todas AND s.con_finiquito),
    'salieron_sin_aguinaldo', (SELECT coalesce(json_agg(json_build_object(
                   'employee_id', s.employee_id, 'nombre_corto', s.nombre_corto, 'codigo', s.codigo,
                   'fecha_ingreso', s.hire_date, 'fecha_baja', s.fecha_baja, 'motivo_baja', s.motivo_baja,
                   'por_servicios', (SELECT public.regimen_de_pago(x.contract_type) = 'SERVICIOS' FROM public.employees x WHERE x.id = s.employee_id),
                   'fecha_ingreso_posterior_a_baja', s.hire_date > s.fecha_baja,
                   'nota', s.nota)
                   ORDER BY s.fecha_baja), '[]'::json)
                   FROM public.aguinaldo_salidas(v_antes, v_corte) s WHERE v_todas AND NOT s.con_finiquito));
END $function$;

CREATE OR REPLACE FUNCTION public.quincena25_esperado(p_anio integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_cargar boolean; v_todas boolean; v_sala bigint;
  -- El salario sólo con el permiso de Salario, como el aguinaldo.
  v_salario boolean := (SELECT public.auth_has_module_permission('staff_salary', 'can_view'));
  v_detalle boolean := (SELECT public.auth_has_module_permission('staff_detail', 'can_view'));
  v_corte  date := make_date(p_anio, 1, 14);
  v_antes  date := make_date(p_anio - 1, 1, 14);
  -- Las bajas sólo desde que es obligatoria (usuario, 2026-12-18: las de 2026
  -- quedan fuera). `aguinaldo_salidas` cuenta desde el día SIGUIENTE a p_desde.
  v_desde_bajas date := greatest(make_date(p_anio - 1, 1, 14),
                                 (public.quincena25_ley()->>'obligatoria_desde')::date - 1);
BEGIN
  SELECT a.puede_cargar, a.ve_todas, a.sala INTO v_cargar, v_todas, v_sala FROM public.aguinaldo_alcance() a;
  IF NOT (v_todas OR v_sala IS NOT NULL) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN json_build_object(
    'anio', p_anio, 'concepto', 'quincena25', 'corte', v_corte, 'desde', v_antes + 1,
    'ley', public.quincena25_ley(),
    've_salario', v_salario,
    'alcance', CASE WHEN v_todas THEN 'red' ELSE 'sucursal' END,
    'branch_id', CASE WHEN v_todas THEN NULL ELSE v_sala END,
    'fuentes', json_build_object(
      'salario_mensual', 'employees.base_salary (vigente hoy: la ley pide el del día del pago)',
      'fecha_ingreso', 'employees.hire_date',
      'cargo', 'roles.name por employees.role_id',
      'sucursal', 'branches.name por employees.branch_id',
      'salidas', 'employee_events tipo TERMINATION vigente desde 2027 y la Quincena 25 del finiquito confirmado en finiquitos'),
    'filas', (SELECT coalesce(json_agg(x ORDER BY x.sucursal NULLS LAST, x.nombre), '[]'::json) FROM (
      SELECT e.id employee_id, coalesce(nullif(btrim(concat_ws(' ', e.first_names, e.last_names)), ''), e.name) nombre,
             e.nombre_corto, e.code codigo, e.dui, r.name cargo, e.branch_id, b.name sucursal,
             e.hire_date fecha_ingreso,
             CASE WHEN public.regimen_de_pago(e.contract_type) = 'SERVICIOS' THEN public.sin_prestacion_por_servicios()
             WHEN e.es_propietario THEN public.sin_prestacion_por_propietario('Quincena 25')
             ELSE public.quincena25_calculo(e.base_salary, e.hire_date, v_corte)
               - CASE WHEN v_salario THEN ARRAY[]::text[] ELSE ARRAY['salario_mensual'] END END calculo,
             (SELECT a.monto FROM public.aguinaldo_pagos a
               WHERE a.concepto = 'quincena25' AND a.anio = p_anio AND a.employee_id = e.id
                 AND a.reemplazado_el IS NULL) boleta_monto
        FROM public.employees e
        LEFT JOIN public.roles r ON r.id = e.role_id
        LEFT JOIN public.branches b ON b.id = e.branch_id
       WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
         AND e.id IN (SELECT public.aguinaldo_empleados_visibles())) x),
    -- Quien salió en el ciclo (desde 2027) con finiquito: la Quincena 25 que
    -- trae su finiquito CONFIRMADO. Sólo para quien ve toda la red.
    'salieron', (SELECT coalesce(json_agg(json_build_object(
                   'employee_id', s.employee_id, 'nombre_corto', s.nombre_corto, 'codigo', s.codigo,
                   'fecha_ingreso', s.hire_date, 'fecha_baja', s.fecha_baja, 'motivo_baja', s.motivo_baja,
                   'por_servicios', (SELECT public.regimen_de_pago(x.contract_type) = 'SERVICIOS' FROM public.employees x WHERE x.id = s.employee_id),
                   'fecha_ingreso_posterior_a_baja', s.hire_date > s.fecha_baja,
                   'quincena25_monto', s.quincena25, 'quincena25_fuente', 'finiquito',
                   'quincena25_estado', CASE WHEN s.confirmado_at IS NOT NULL THEN 'confirmado'
                                             WHEN json_array_length(s.documentos) > 0 THEN 'sin_confirmar'
                                             ELSE 'sin_documento' END,
                   'cuadra_con_acordado', CASE WHEN s.total IS NOT NULL AND s.monto_acordado IS NOT NULL
                                               THEN abs(s.total - s.monto_acordado) < 0.01 END,
                   'confirmado_por_nombre', s.confirmado_por_nombre, 'confirmado_at', s.confirmado_at,
                   'finiquito', CASE WHEN v_detalle THEN s.documentos END)
                   ORDER BY s.fecha_baja), '[]'::json)
                   FROM public.aguinaldo_salidas(v_desde_bajas, v_corte) s WHERE v_todas AND s.con_finiquito),
    'salieron_sin_quincena25', (SELECT coalesce(json_agg(json_build_object(
                   'employee_id', s.employee_id, 'nombre_corto', s.nombre_corto, 'codigo', s.codigo,
                   'fecha_ingreso', s.hire_date, 'fecha_baja', s.fecha_baja, 'motivo_baja', s.motivo_baja,
                   'por_servicios', (SELECT public.regimen_de_pago(x.contract_type) = 'SERVICIOS' FROM public.employees x WHERE x.id = s.employee_id),
                   'fecha_ingreso_posterior_a_baja', s.hire_date > s.fecha_baja,
                   'nota', s.nota)
                   ORDER BY s.fecha_baja), '[]'::json)
                   FROM public.aguinaldo_salidas(v_desde_bajas, v_corte) s WHERE v_todas AND NOT s.con_finiquito));
END $function$;

CREATE OR REPLACE FUNCTION public.boletas_aguinaldo(p_anio integer, p_concepto text DEFAULT 'aguinaldo'::text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_cargar boolean; v_todas boolean; v_sala bigint;
  -- El corte del concepto: 12 de diciembre (aguinaldo) o 14 de enero (Quincena 25).
  v_corte  date := CASE p_concepto WHEN 'quincena25' THEN make_date(p_anio, 1, 14) ELSE make_date(p_anio, 12, 12) END;
  v_salario boolean := (SELECT public.auth_has_module_permission('staff_salary', 'can_view'));
  v_ocultar text[] := ARRAY['salario_mensual', 'salario_diario', 'salario_diario_exacto'];
BEGIN
  IF p_concepto IS NULL OR p_concepto NOT IN ('aguinaldo', 'quincena25') THEN
    RAISE EXCEPTION 'CONCEPTO_INVALIDO' USING ERRCODE = '22023';
  END IF;
  SELECT a.puede_cargar, a.ve_todas, a.sala INTO v_cargar, v_todas, v_sala FROM public.aguinaldo_alcance() a;
  IF NOT (v_todas OR v_sala IS NOT NULL) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN json_build_object(
    'anio', p_anio, 'concepto', p_concepto,
    'puede_cargar', v_cargar,
    've_salario', v_salario,
    'alcance', CASE WHEN v_todas THEN 'red' ELSE 'sucursal' END,
    'branch_id', CASE WHEN v_todas THEN NULL ELSE v_sala END,
    -- La comparación la hace la base y vuelve como marca: quien no ve el
    -- salario sabe si la boleta cuadra sin ver el número. NULL = la boleta no
    -- lo dice (no se pudo comparar), nunca «no cuadra».
    'filas', (SELECT coalesce(json_agg(json_build_object(
                'id', a.id, 'employee_id', a.employee_id, 'nombre_corto', e.nombre_corto, 'codigo', e.code,
                'branch_id', e.branch_id, 'sucursal', b.name, 'activo', e.status = 'ACTIVO',
                'monto', a.monto, 'fecha_pago', a.fecha_pago, 'periodo_desde', a.periodo_desde, 'periodo_hasta', a.periodo_hasta,
                'archivo_url', a.archivo, 'subido_por', a.creado_por, 'subido_por_nombre', s.nombre_corto, 'subido_el', a.created_at,
                'reemplazos', (SELECT count(*) FROM public.aguinaldo_pagos r
                                WHERE r.concepto = a.concepto AND r.anio = a.anio AND r.employee_id = a.employee_id AND r.reemplazado_el IS NOT NULL),
                -- El promedio de extras también se oculta (Revisión): con él y el
                -- total de la boleta se despeja el salario diario.
                'leido', a.datos_leidos - CASE WHEN v_salario THEN ARRAY[]::text[] ELSE v_ocultar || 'promedio_extras'::text END,
                'calculo_con_boleta', c.calc - CASE WHEN v_salario THEN ARRAY[]::text[] ELSE v_ocultar || 'promedio_extras'::text END,
                'cuadra', json_build_object(
                  'total', CASE WHEN c.leido_total IS NOT NULL AND (c.calc->>'monto') IS NOT NULL
                                THEN abs(c.leido_total - coalesce((c.calc->>'monto_con_extras')::numeric, (c.calc->>'monto')::numeric)) < 0.01 END,
                  'dias', CASE WHEN c.leido_dias IS NOT NULL AND (c.calc->>'dias') IS NOT NULL
                               THEN abs(c.leido_dias - (c.calc->>'dias')::numeric) < 0.01 END,
                  'salario_mensual', CASE WHEN c.leido_mensual IS NOT NULL AND e.base_salary IS NOT NULL
                                          THEN abs(c.leido_mensual - e.base_salary) < 0.01 END,
                  -- El diario de la boleta puede venir con 2 o con más decimales.
                  'salario_diario', CASE WHEN c.leido_diario IS NOT NULL AND (c.calc->>'salario_diario') IS NOT NULL
                                         THEN abs(c.leido_diario - (c.calc->>'salario_diario')::numeric) < 0.01 END),
                -- Las dos de salario en una: false si alguna no cuadra, NULL si la
                -- boleta no dice ninguna.
                'salario_coincide', CASE
                  WHEN c.leido_mensual IS NULL AND c.leido_diario IS NULL THEN NULL
                  WHEN (c.leido_mensual IS NOT NULL AND (e.base_salary IS NULL OR abs(c.leido_mensual - e.base_salary) >= 0.01))
                    OR (c.leido_diario IS NOT NULL AND ((c.calc->>'salario_diario') IS NULL
                        OR abs(c.leido_diario - (c.calc->>'salario_diario')::numeric) >= 0.01)) THEN false
                  ELSE true END)
              ORDER BY b.name NULLS LAST, e.nombre_corto), '[]'::json)
                FROM public.aguinaldo_pagos a
                JOIN public.employees e ON e.id = a.employee_id
                LEFT JOIN public.branches b ON b.id = e.branch_id
                LEFT JOIN public.employees s ON s.id = a.creado_por
                CROSS JOIN LATERAL (SELECT
                    CASE WHEN public.regimen_de_pago(e.contract_type) = 'SERVICIOS' THEN public.sin_prestacion_por_servicios()
                         WHEN e.es_propietario THEN public.sin_prestacion_por_propietario(CASE p_concepto WHEN 'quincena25' THEN 'Quincena 25' ELSE 'aguinaldo' END)
                         WHEN p_concepto = 'quincena25'
                         THEN public.quincena25_calculo(e.base_salary, e.hire_date, v_corte)
                         ELSE public.aguinaldo_calculo(e.base_salary, e.hire_date, v_corte,
                                public.aguinaldo_numero(a.datos_leidos->>'promedio_extras')) END calc,
                    coalesce(public.aguinaldo_numero(a.datos_leidos->>'total'), a.monto) leido_total,
                    public.aguinaldo_numero(a.datos_leidos->>'dias') leido_dias,
                    public.aguinaldo_numero(a.datos_leidos->>'salario_mensual') leido_mensual,
                    public.aguinaldo_numero(a.datos_leidos->>'salario_diario') leido_diario) c
               WHERE a.concepto = p_concepto AND a.anio = p_anio AND a.reemplazado_el IS NULL
                 AND (v_todas OR e.branch_id = v_sala)),
    'total', (SELECT coalesce(sum(a.monto), 0) FROM public.aguinaldo_pagos a JOIN public.employees e ON e.id = a.employee_id
               WHERE a.concepto = p_concepto AND a.anio = p_anio AND a.reemplazado_el IS NULL AND (v_todas OR e.branch_id = v_sala)),
    -- En planilla y activos: el criterio de `soloPersonalEnPlanilla`, más ACTIVO.
    'activos', (SELECT coalesce(json_agg(e.id ORDER BY e.nombre_corto), '[]'::json)
                  FROM public.employees e
                 WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
                   AND (v_todas OR e.branch_id = v_sala)));
END $function$;

REVOKE EXECUTE ON FUNCTION public.aguinaldo_esperado(integer), public.quincena25_esperado(integer), public.boletas_aguinaldo(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aguinaldo_esperado(integer), public.quincena25_esperado(integer), public.boletas_aguinaldo(integer, text) TO authenticated, service_role;
