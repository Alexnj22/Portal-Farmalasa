-- Aguinaldo: sin el permiso de Salario, `boletas_aguinaldo` tampoco devuelve
-- el promedio de extras (leído ni en la cuenta con la boleta). Revisión,
-- 2026-12-18: con el promedio y el total se despeja el salario diario.
SET lock_timeout = '5s';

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
