-- Aguinaldo: el salario sólo para quien tiene el permiso de Salario.
--
-- Decisión del usuario (2026-12-18): «solo quien tiene permiso de salario».
-- `aguinaldo_esperado` y `boletas_aguinaldo` devuelven salario mensual y
-- diario (calculado y leído de la boleta) sólo con staff_salary can_view; sin
-- él, la fila conserva monto, días, rango y antigüedad, y `cuadra` dice si la
-- boleta coincide sin mostrar el número.
--
-- `datos_leidos` lleva el salario leído: se le quita el SELECT directo a
-- `authenticated` (nadie lo lee de la tabla; las pantallas van por las
-- funciones). Las demás columnas siguen igual.
--
-- Además (Revisión): `aguinaldo_numero` acepta la coma de miles.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.aguinaldo_numero(p text)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  -- Acepta la coma de miles («1,234.50»), sólo bien agrupada: «1,5» no es 1.5.
  SELECT CASE WHEN btrim(coalesce(p, '')) ~ '^-?([0-9]+|[0-9]{1,3}(,[0-9]{3})+)(\.[0-9]+)?$'
              THEN replace(btrim(p), ',', '')::numeric END;
$function$;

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
      'salidas', 'employee_events tipo TERMINATION (metadata.terminationReason y liquidacionEstimada)'),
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
    -- Quien salió en el año cobra el proporcional en su liquidación (Art. 202
    -- CT con responsabilidad del patrono; Art. 9 de la Ley de renuncia
    -- voluntaria). No lleva boleta de diciembre: se muestra lo que dijo la baja.
    -- La sala de una persona que salió ya no existe en su ficha: sólo las ve
    -- quien ve toda la red.
    'salieron', (SELECT coalesce(json_agg(json_build_object(
                   'employee_id', e.id, 'nombre_corto', e.nombre_corto, 'codigo', e.code,
                   'fecha_baja', ev.date, 'motivo_baja', ev.metadata->>'terminationReason',
                   'aguinaldo_en_liquidacion', (SELECT r FROM jsonb_array_elements(ev.metadata->'liquidacionEstimada'->'rubros') r
                                                 WHERE r->>'clave' = 'aguinaldo' LIMIT 1))
                   ORDER BY ev.date), '[]'::json)
                   -- Una por persona: la baja aplicada más reciente (una ficha
                   -- puede tener la baja registrada dos veces).
                   FROM (SELECT DISTINCT ON (x.employee_id) x.*
                           FROM public.employee_events x
                          WHERE x.type = 'TERMINATION' AND x.date > v_antes AND x.date <= v_corte
                            AND coalesce(x.metadata->>'applyStatus', '') = 'APPLIED'
                          ORDER BY x.employee_id, x.date DESC, x.created_at DESC) ev
                   JOIN public.employees e ON e.id = ev.employee_id
                  WHERE v_todas AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')));
END $function$;

CREATE OR REPLACE FUNCTION public.boletas_aguinaldo(p_anio integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_cargar boolean; v_todas boolean; v_sala bigint;
  v_corte  date := make_date(p_anio, 12, 12);
  v_salario boolean := (SELECT public.auth_has_module_permission('staff_salary', 'can_view'));
  v_ocultar text[] := ARRAY['salario_mensual', 'salario_diario', 'salario_diario_exacto'];
BEGIN
  SELECT a.puede_cargar, a.ve_todas, a.sala INTO v_cargar, v_todas, v_sala FROM public.aguinaldo_alcance() a;
  IF NOT (v_todas OR v_sala IS NOT NULL) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN json_build_object(
    'anio', p_anio,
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
                                WHERE r.anio = a.anio AND r.employee_id = a.employee_id AND r.reemplazado_el IS NOT NULL),
                'leido', a.datos_leidos - CASE WHEN v_salario THEN ARRAY[]::text[] ELSE ARRAY['salario_mensual', 'salario_diario'] END,
                'calculo_con_boleta', c.calc - CASE WHEN v_salario THEN ARRAY[]::text[] ELSE v_ocultar END,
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
                    public.aguinaldo_calculo(e.base_salary, e.hire_date, v_corte,
                      public.aguinaldo_numero(a.datos_leidos->>'promedio_extras')) calc,
                    coalesce(public.aguinaldo_numero(a.datos_leidos->>'total'), a.monto) leido_total,
                    public.aguinaldo_numero(a.datos_leidos->>'dias') leido_dias,
                    public.aguinaldo_numero(a.datos_leidos->>'salario_mensual') leido_mensual,
                    public.aguinaldo_numero(a.datos_leidos->>'salario_diario') leido_diario) c
               WHERE a.anio = p_anio AND a.reemplazado_el IS NULL
                 AND (v_todas OR e.branch_id = v_sala)),
    'total', (SELECT coalesce(sum(a.monto), 0) FROM public.aguinaldo_pagos a JOIN public.employees e ON e.id = a.employee_id
               WHERE a.anio = p_anio AND a.reemplazado_el IS NULL AND (v_todas OR e.branch_id = v_sala)),
    -- En planilla y activos: el criterio de `soloPersonalEnPlanilla`, más ACTIVO.
    'activos', (SELECT coalesce(json_agg(e.id ORDER BY e.nombre_corto), '[]'::json)
                  FROM public.employees e
                 WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
                   AND (v_todas OR e.branch_id = v_sala)));
END $function$;

REVOKE SELECT ON public.aguinaldo_pagos FROM authenticated;
GRANT SELECT (id, anio, employee_id, monto, fecha_pago, periodo_desde, periodo_hasta, archivo,
              creado_por, created_at, reemplazado_el, reemplazado_por) ON public.aguinaldo_pagos TO authenticated;
