-- Aguinaldo: «Ya cobraron» sale del FINIQUITO, nunca de la estimación.
--
-- Usuario, 2026-12-18: «marilyn y yessica no aplican, porque dice que
-- aguinaldo en su liquidaicon cuando no tuvieron? telma y jhonathan si, lo
-- tienen en el finiquito, de ahi se debe tomar el dato.»
-- `salieron` tomaba el rubro de `liquidacionEstimada`, que es la cuenta que
-- hace la pantalla de baja, no lo pagado. Ahora:
--   `salieron` = bajas del año CON finiquito; el monto del aguinaldo va null
--     (el finiquito es un documento y no lo trae aparte) con el documento.
--   `salieron_sin_aguinaldo` = bajas sin finiquito, con el motivo y la nota.
--   Las dos, sin las versiones `SUPERSEDED` de una baja editada.
SET lock_timeout = '5s';

-- Las bajas aplicadas del año de aguinaldo, una por persona: la vigente (no
-- `SUPERSEDED`; una baja editada deja la anterior marcada así), y si hay más
-- de una, la más reciente. Con finiquito = `hasFiniquito` en la baja. Los
-- documentos del finiquito son los de CUALQUIER versión de esa baja (el
-- archivo queda colgado del evento original, no de la edición).
-- Interna: sólo la llama `aguinaldo_esperado` (DEFINER), que decide quién ve.
CREATE OR REPLACE FUNCTION public.aguinaldo_salidas(p_desde date, p_hasta date)
 RETURNS TABLE (employee_id uuid, nombre_corto text, codigo text, hire_date date, fecha_baja date,
                motivo_baja text, nota text, con_finiquito boolean, documentos json)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT e.id, e.nombre_corto, e.code, e.hire_date, ev.date, ev.metadata->>'terminationReason', ev.metadata->>'note',
         coalesce((ev.metadata->>'hasFiniquito')::boolean, false),
         (SELECT coalesce(json_agg(json_build_object('id', d.id, 'nombre', d.name, 'url', d.url) ORDER BY d.created_at), '[]'::json)
            FROM public.employee_documents d
           WHERE d.employee_id = e.id
             AND d.event_id IN (SELECT x.id FROM public.employee_events x
                                 WHERE x.employee_id = e.id AND x.type = 'TERMINATION' AND x.date = ev.date))
    FROM (SELECT DISTINCT ON (x.employee_id) x.*
            FROM public.employee_events x
           WHERE x.type = 'TERMINATION' AND x.date > p_desde AND x.date <= p_hasta
             AND coalesce(x.metadata->>'applyStatus', '') = 'APPLIED'
             AND coalesce(x.metadata->>'status', '') <> 'SUPERSEDED'
           ORDER BY x.employee_id, x.date DESC, x.created_at DESC) ev
    JOIN public.employees e ON e.id = ev.employee_id
   WHERE e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado';
$function$;
REVOKE EXECUTE ON FUNCTION public.aguinaldo_salidas(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aguinaldo_salidas(date, date) TO service_role;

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
      'salidas', 'employee_events tipo TERMINATION vigente (terminationReason, hasFiniquito) y el finiquito en employee_documents del evento'),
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
               WHERE a.anio = p_anio AND a.employee_id = e.id AND a.reemplazado_el IS NULL) boleta_monto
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
    -- documento del evento (`employee_documents.event_id`) y no trae el
    -- aguinaldo por separado en ningún dato: `aguinaldo_monto` va null hasta
    -- que exista de dónde leerlo, nunca la estimación.
    -- Quien salió SIN finiquito no va acá: va en `salieron_sin_aguinaldo`.
    -- Sólo para quien ve toda la red (la sala de quien salió ya no está en su ficha).
    'salieron', (SELECT coalesce(json_agg(json_build_object(
                   'employee_id', s.employee_id, 'nombre_corto', s.nombre_corto, 'codigo', s.codigo,
                   'fecha_ingreso', s.hire_date, 'fecha_baja', s.fecha_baja, 'motivo_baja', s.motivo_baja,
                   'fecha_ingreso_posterior_a_baja', s.hire_date > s.fecha_baja,
                   'aguinaldo_monto', NULL::numeric, 'aguinaldo_fuente', 'finiquito',
                   'finiquito', s.documentos)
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
