-- Aguinaldo esperado: lo que la ley manda pagar a cada persona, calculado con
-- lo que el portal ya sabe (pedido del usuario, 2026-12-18: «como tienes toda
-- la info, ya la debes de mostrar, y yo solo subir la foto»).
--
-- La ley vive en UN lugar: `aguinaldo_ley()` (constantes, con su artículo) y
-- `aguinaldo_calculo()` (la cuenta, pura e IMMUTABLE: se prueba sin datos).
-- Gemelo en el frente: `diasDeAguinaldo` de src/utils/bajaLegal.js (la
-- liquidación); los dos se mueven juntos.
--
-- Código de Trabajo (docs/legal/normativa/laboral/codigo_de_trabajo_2025-08.txt):
--   Art. 196: una prima por cada año de trabajo.
--   Art. 197: completa con un año o más; quien al 12 de diciembre no tuviere un
--     año, «la parte proporcional al tiempo laborado de la cantidad que les
--     habría correspondido si hubieren completado un año».
--   Art. 198: 1 a <3 años, 15 días; 3 a <10, 19 días; 10 o más, 21 días.
--   Art. 199: salario por unidad de tiempo → el salario básico a la fecha de
--     pago; otra forma de estipulación → promedio de los 6 meses anteriores
--     entre los días laborables.
--   Art. 200: se paga entre el 12 y el 20 de diciembre.
--   Art. 202 CT y Art. 9 de la Ley de renuncia voluntaria: quien sale con
--     responsabilidad del patrono o por renuncia cobra el proporcional en SU
--     liquidación, no en diciembre.
--
-- Los extras (horas extra, nocturnidad, asuetos) NO los exige el Art. 199 para
-- salario por tiempo; la boleta de la empresa los suma igual. El portal no
-- tiene planillas ni marcaciones de jun–nov (payroll_entries y timesheets
-- vacías el 2026-12-18): `extras` va null con su motivo y el monto con extras
-- sale del promedio que lea la boleta.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.aguinaldo_ley()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_build_object(
    'corte', jsonb_build_object('mes', 12, 'dia', 12, 'articulo', 'Art. 197 CT'),
    'pago', jsonb_build_object('desde_dia', 12, 'hasta_dia', 20, 'articulo', 'Art. 200 CT'),
    'divisor_diario', 30,
    'dias_del_anio', 365,
    'rangos', jsonb_build_array(
      jsonb_build_object('rango', 'proporcional', 'desde_anios', 0, 'hasta_anios', 1, 'dias', 15, 'articulo', 'Art. 197 inc. 2.º CT'),
      jsonb_build_object('rango', '15', 'desde_anios', 1, 'hasta_anios', 3, 'dias', 15, 'articulo', 'Art. 198 ord. 1.º CT'),
      jsonb_build_object('rango', '19', 'desde_anios', 3, 'hasta_anios', 10, 'dias', 19, 'articulo', 'Art. 198 ord. 2.º CT'),
      jsonb_build_object('rango', '21', 'desde_anios', 10, 'hasta_anios', NULL, 'dias', 21, 'articulo', 'Art. 198 ord. 3.º CT')));
$function$;

-- La cuenta de una persona. El redondeo es REGLA DE LA EMPRESA (copia su
-- boleta), no de la ley: el Código sólo dice «salario de quince días».
--   diario      = mensual / 30 a centavos (como Nómina, `planilla.js`);
--   monto       = diario × días (proporcional: × días trabajados / 365);
--   con extras  = (mensual / 30 + promedio por día) × días, sin redondear el
--                 diario antes (así la boleta da $215.99 y no $216.02).
CREATE OR REPLACE FUNCTION public.aguinaldo_calculo(p_mensual numeric, p_ingreso date, p_corte date,
                                                    p_promedio_extras numeric DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ley     jsonb := public.aguinaldo_ley();
  v_anios   integer;
  v_dias_r  integer;
  v_rango   jsonb;
  v_exacto  numeric;
  v_diario  numeric;
  v_dias    numeric;
  v_trab    integer;
  v_prop    boolean;
BEGIN
  IF p_mensual IS NULL OR p_mensual <= 0 THEN
    RETURN jsonb_build_object('motivo', 'sin salario');
  END IF;
  IF p_ingreso IS NULL THEN
    RETURN jsonb_build_object('motivo', 'sin fecha de ingreso');
  END IF;
  IF p_ingreso > p_corte THEN
    RETURN jsonb_build_object('motivo', 'ingresó después del corte');
  END IF;
  v_anios  := extract(year FROM age(p_corte, p_ingreso))::int;
  v_dias_r := p_corte - (p_ingreso + make_interval(years => v_anios))::date;
  SELECT r INTO v_rango FROM jsonb_array_elements(v_ley->'rangos') r
   WHERE v_anios >= (r->>'desde_anios')::int AND (r->'hasta_anios' = 'null'::jsonb OR v_anios < (r->>'hasta_anios')::int);
  v_prop   := v_rango->>'rango' = 'proporcional';
  v_exacto := round(p_mensual / (v_ley->>'divisor_diario')::numeric, 4);
  v_diario := round(p_mensual / (v_ley->>'divisor_diario')::numeric, 2);
  -- Proporcional: los días desde el ingreso hasta el corte (la misma cuenta
  -- que la liquidación, `bajaLegal.js`), sobre 365.
  v_trab   := CASE WHEN v_prop THEN p_corte - p_ingreso END;
  v_dias   := CASE WHEN v_prop
                   THEN round((v_rango->>'dias')::numeric * v_trab / (v_ley->>'dias_del_anio')::numeric, 4)
                   ELSE (v_rango->>'dias')::numeric END;
  RETURN jsonb_build_object(
    'antiguedad_anios', v_anios, 'antiguedad_dias', v_dias_r,
    'rango', v_rango->>'rango', 'articulo', v_rango->>'articulo',
    'dias_del_rango', (v_rango->>'dias')::int, 'dias_trabajados', v_trab, 'dias', v_dias,
    'salario_mensual', p_mensual, 'salario_diario', v_diario, 'salario_diario_exacto', v_exacto,
    'monto', round(v_diario * v_dias, 2),
    'promedio_extras', p_promedio_extras,
    'monto_con_extras', CASE WHEN p_promedio_extras IS NOT NULL
                             THEN round((p_mensual / (v_ley->>'divisor_diario')::numeric + p_promedio_extras) * v_dias, 2) END,
    'motivo', NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.aguinaldo_esperado(p_anio integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_cargar boolean; v_todas boolean; v_sala bigint;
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
             public.aguinaldo_calculo(e.base_salary, e.hire_date, v_corte)
               || CASE WHEN e.forma_estipulacion_salario IS DISTINCT FROM 'TIEMPO'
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


-- Un número leído de la boleta (texto libre del lector) o NULL: nunca lanza.
CREATE OR REPLACE FUNCTION public.aguinaldo_numero(p text)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE WHEN btrim(coalesce(p, '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN btrim(p)::numeric END;
$function$;

-- Lo que leyó la boleta, por fila, y la cuenta esperada con SU promedio de
-- extras: la pantalla compara sin hacer cuentas.
CREATE OR REPLACE FUNCTION public.boletas_aguinaldo(p_anio integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_cargar boolean; v_todas boolean; v_sala bigint;
  v_corte  date := make_date(p_anio, 12, 12);
BEGIN
  SELECT a.puede_cargar, a.ve_todas, a.sala INTO v_cargar, v_todas, v_sala FROM public.aguinaldo_alcance() a;
  IF NOT (v_todas OR v_sala IS NOT NULL) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN json_build_object(
    'anio', p_anio,
    'puede_cargar', v_cargar,
    'alcance', CASE WHEN v_todas THEN 'red' ELSE 'sucursal' END,
    'branch_id', CASE WHEN v_todas THEN NULL ELSE v_sala END,
    'filas', (SELECT coalesce(json_agg(json_build_object(
                'id', a.id, 'employee_id', a.employee_id, 'nombre_corto', e.nombre_corto, 'codigo', e.code,
                'branch_id', e.branch_id, 'sucursal', b.name, 'activo', e.status = 'ACTIVO',
                'monto', a.monto, 'fecha_pago', a.fecha_pago, 'periodo_desde', a.periodo_desde, 'periodo_hasta', a.periodo_hasta,
                'archivo_url', a.archivo, 'subido_por', a.creado_por, 'subido_por_nombre', s.nombre_corto, 'subido_el', a.created_at,
                'reemplazos', (SELECT count(*) FROM public.aguinaldo_pagos r
                                WHERE r.anio = a.anio AND r.employee_id = a.employee_id AND r.reemplazado_el IS NOT NULL),
                'leido', a.datos_leidos,
                'calculo_con_boleta', public.aguinaldo_calculo(e.base_salary, e.hire_date, v_corte,
                                        public.aguinaldo_numero(a.datos_leidos->>'promedio_extras')))
              ORDER BY b.name NULLS LAST, e.nombre_corto), '[]'::json)
                FROM public.aguinaldo_pagos a
                JOIN public.employees e ON e.id = a.employee_id
                LEFT JOIN public.branches b ON b.id = e.branch_id
                LEFT JOIN public.employees s ON s.id = a.creado_por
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

REVOKE EXECUTE ON FUNCTION public.aguinaldo_ley(), public.aguinaldo_calculo(numeric, date, date, numeric),
  public.aguinaldo_esperado(integer), public.aguinaldo_numero(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aguinaldo_ley(), public.aguinaldo_calculo(numeric, date, date, numeric),
  public.aguinaldo_esperado(integer), public.aguinaldo_numero(text) TO authenticated, service_role;
