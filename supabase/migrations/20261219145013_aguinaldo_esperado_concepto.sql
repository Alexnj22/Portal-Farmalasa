-- aguinaldo_esperado: la boleta es la de AGUINALDO (Revisión, 2026-12-19).
--
-- Desde 20261218223602_quincena25, `aguinaldo_pagos` guarda también la
-- Quincena 25. La subconsulta de `boleta_monto` no filtraba el concepto: con
-- las dos boletas del mismo año para la misma persona daba ERROR 21000 (más de
-- una fila) y la pantalla de Aguinaldo se caía para todos; con sólo la de
-- Quincena 25, la tomaba como boleta de aguinaldo. Partida de la definición
-- VIVA; el único cambio es `a.concepto = 'aguinaldo'`.
-- Las demás que leen la tabla ya distinguen: `boletas_aguinaldo`,
-- `guardar_boleta_aguinaldo` y `quincena25_esperado` filtran por concepto, y
-- `aguinaldo_puede_ver_archivo` cruza por la ruta exacta del archivo (EXISTS).
SET lock_timeout = '5s';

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
             (public.aguinaldo_calculo(e.base_salary, e.hire_date, v_corte)
               - CASE WHEN v_salario THEN ARRAY[]::text[] ELSE v_ocultar END)
               -- Un motivo propio (sin salario, sin ingreso) no se pisa; la forma de
               -- salario ausente NO es «otra forma»: se dice tal cual (Diseño, 2026-12-18).
               || CASE WHEN public.aguinaldo_calculo(e.base_salary, e.hire_date, v_corte)->>'motivo' IS NOT NULL THEN '{}'::jsonb
                       WHEN e.forma_estipulacion_salario IS NULL
                       THEN jsonb_build_object('motivo', 'sin forma de salario registrada')
                       WHEN e.forma_estipulacion_salario <> 'TIEMPO'
                       THEN jsonb_build_object('motivo', 'salario no estipulado por tiempo: el Art. 199 ord. 2.º pide el promedio de 6 meses')
                       ELSE '{}'::jsonb END calculo,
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
                   'fecha_ingreso_posterior_a_baja', s.hire_date > s.fecha_baja,
                   'nota', s.nota)
                   ORDER BY s.fecha_baja), '[]'::json)
                   FROM public.aguinaldo_salidas(v_antes, v_corte) s WHERE v_todas AND NOT s.con_finiquito));
END $function$;
