-- Quincena 25: la gemela del aguinaldo.
--
-- Usuario, 2026-12-18: «aparte del aguinaldo, necesito otra similar para la
-- quincena 25»; la manejan y la ven los mismos que el aguinaldo («si, igual»),
-- y las bajas de 2026 quedan fuera: sólo cuentan desde el 1 de enero de 2027
-- («si»).
--
-- ⚠️ FUENTE: D. L. 499 (Ley Especial de la Quincena Veinticinco, D.O.
-- 14-ene-2026) e Instructivo MTPS 01/2026 (D.O. 14-sep-2026), LEÍDOS EN PRENSA
-- Y EN UN DESPACHO DE ABOGADOS, NO EN EL TEXTO OFICIAL. Lo que dicen:
--   · obligatoria en el sector privado desde enero de 2027;
--   · salario nominal mensual ≤ $1,500; más de eso, NADA (exclusión, no tope);
--   · 50% del salario nominal vigente el día del pago; las comisiones no entran;
--   · completa con 1 año continuo al 14 de enero; si no, proporcional:
--     50% × salario ÷ 365 × días desde el ingreso hasta el 14-ene inclusive;
--   · se paga del 15 al 25 de enero, de una vez, sin renta, ISSS ni AFP;
--   · una baja la lleva proporcional en la liquidación (desde el 15-ene).
--
-- No se duplica lo del aguinaldo: `aguinaldo_pagos` lleva `concepto`, y
-- `guardar_boleta_aguinaldo` / `boletas_aguinaldo` lo reciben con
-- 'aguinaldo' por defecto (las llamadas de hoy no cambian). El permiso es el
-- mismo módulo `aguinaldo` (`aguinaldo_alcance()`).
-- jsonb-agg: `guardar_boleta_aguinaldo` reescribe `employees.employee_documents`,
--   que ES jsonb: un arreglo de los documentos de UNA persona (decenas, no miles).
--   (Línea agregada al archivo después de aplicar: es sólo comentario.)
SET lock_timeout = '5s';

-- ── Pagos: un concepto por boleta ──────────────────────────────────────────
ALTER TABLE public.aguinaldo_pagos
  ADD COLUMN IF NOT EXISTS concepto text NOT NULL DEFAULT 'aguinaldo'
  CONSTRAINT aguinaldo_pagos_concepto_check CHECK (concepto IN ('aguinaldo', 'quincena25'));
DROP INDEX IF EXISTS public.aguinaldo_pagos_vigente_uq;
CREATE UNIQUE INDEX IF NOT EXISTS aguinaldo_pagos_vigente_uq
  ON public.aguinaldo_pagos (concepto, anio, employee_id) WHERE reemplazado_el IS NULL;
-- La lectura es por columna (`datos_leidos` no se da): la nueva, explícita.
GRANT SELECT (concepto) ON public.aguinaldo_pagos TO authenticated;

-- ── La ley y el cálculo ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.quincena25_ley()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_build_object(
    'porcentaje', 0.5,
    'tope_salario', 1500, 'tope_es_exclusion', true,
    'corte', jsonb_build_object('mes', 1, 'dia', 14),
    'inicio_del_ciclo', jsonb_build_object('mes', 1, 'dia', 15),
    'pago', jsonb_build_object('mes', 1, 'desde_dia', 15, 'hasta_dia', 25, 'fraccionable', false),
    'dias_del_anio', 365,
    'obligatoria_desde', '2027-01-01',
    'sin_descuentos', jsonb_build_array('renta', 'ISSS', 'AFP'), 'inembargable', true,
    'independiente_del_aguinaldo', true,
    'fuente', 'D. L. 499 (Ley Especial de la Quincena Veinticinco, D.O. 14-ene-2026) e Instructivo MTPS 01/2026 (D.O. 14-sep-2026), leídos en prensa y en un despacho de abogados, no en el texto oficial');
$function$;

-- Lo que corresponde al corte (14 de enero del año del pago). `excluido` =
-- salario mayor al tope: no recibe nada, no es un monto topado.
CREATE OR REPLACE FUNCTION public.quincena25_calculo(p_mensual numeric, p_ingreso date, p_corte date)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ley    jsonb := public.quincena25_ley();
  v_inicio date;
  v_dias   integer;
  v_comp   boolean;
BEGIN
  IF p_mensual IS NULL OR p_mensual <= 0 THEN
    RETURN jsonb_build_object('motivo', 'sin salario registrado');
  END IF;
  IF p_ingreso IS NULL THEN
    RETURN jsonb_build_object('motivo', 'sin fecha de ingreso');
  END IF;
  IF p_ingreso > p_corte THEN
    RETURN jsonb_build_object('motivo', 'ingresó después del corte');
  END IF;
  IF p_mensual > (v_ley->>'tope_salario')::numeric THEN
    RETURN jsonb_build_object('salario_mensual', p_mensual, 'excluido', true, 'monto', 0,
                              'motivo', 'salario mayor a $1,500');
  END IF;
  -- El ciclo: del 15 de enero del año anterior al corte, inclusive.
  v_inicio := (p_corte - interval '1 year')::date + 1;
  v_comp   := p_ingreso <= v_inicio;
  v_dias   := CASE WHEN v_comp THEN (v_ley->>'dias_del_anio')::int
                   ELSE least(p_corte - p_ingreso + 1, (v_ley->>'dias_del_anio')::int) END;
  RETURN jsonb_build_object(
    'salario_mensual', p_mensual, 'excluido', false,
    'completa', v_comp, 'desde', greatest(p_ingreso, v_inicio), 'hasta', p_corte,
    'dias', v_dias, 'dias_del_anio', (v_ley->>'dias_del_anio')::int,
    'monto', round(p_mensual * (v_ley->>'porcentaje')::numeric * v_dias / (v_ley->>'dias_del_anio')::numeric, 2),
    'motivo', NULL);
END $function$;

-- ── Las bajas: ahora también la Quincena 25 del finiquito confirmado ───────
DROP FUNCTION IF EXISTS public.aguinaldo_salidas(date, date);
CREATE FUNCTION public.aguinaldo_salidas(p_desde date, p_hasta date)
 RETURNS TABLE (employee_id uuid, nombre_corto text, codigo text, hire_date date, fecha_baja date,
                motivo_baja text, nota text, con_finiquito boolean, documentos json,
                aguinaldo numeric, total numeric, monto_acordado numeric, confirmado_por_nombre text, confirmado_at timestamptz,
                quincena25 numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT e.id, e.nombre_corto, e.code, e.hire_date, ev.date, ev.metadata->>'terminationReason', ev.metadata->>'note',
         coalesce((ev.metadata->>'hasFiniquito')::boolean, false),
         (SELECT coalesce(json_agg(json_build_object('id', d.id, 'nombre', d.name, 'url', d.url) ORDER BY d.created_at), '[]'::json)
            FROM public.employee_documents d WHERE d.id = ANY (docs.ids)),
         f.aguinaldo, f.total, coalesce(f.monto_acordado, public.aguinaldo_numero(ev.metadata->>'montoAcordado')),
         c.nombre_corto, f.confirmado_at, f.quincena25
    FROM (SELECT DISTINCT ON (x.employee_id) x.*
            FROM public.employee_events x
           WHERE x.type = 'TERMINATION' AND x.date > p_desde AND x.date <= p_hasta
             AND coalesce(x.metadata->>'applyStatus', '') = 'APPLIED'
             AND coalesce(x.metadata->>'status', '') <> 'SUPERSEDED'
           ORDER BY x.employee_id, x.date DESC, x.created_at DESC) ev
    JOIN public.employees e ON e.id = ev.employee_id
    -- Los documentos de CUALQUIER versión de esa baja (el archivo queda en la original).
    CROSS JOIN LATERAL (SELECT coalesce(array_agg(d.id), '{}') ids FROM public.employee_documents d
                         WHERE d.employee_id = e.id
                           AND d.event_id IN (SELECT y.id FROM public.employee_events y
                                               WHERE y.employee_id = e.id AND y.type = 'TERMINATION' AND y.date = ev.date)) docs
    LEFT JOIN LATERAL (SELECT f.* FROM public.finiquitos f
                        WHERE f.documento_id = ANY (docs.ids) AND f.reemplazado_el IS NULL
                        ORDER BY f.confirmado_at DESC LIMIT 1) f ON true
    LEFT JOIN public.employees c ON c.id = f.confirmado_por
   WHERE e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado';
$function$;
REVOKE EXECUTE ON FUNCTION public.aguinaldo_salidas(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aguinaldo_salidas(date, date) TO service_role;

-- ── Boletas: guardar y listar por concepto ─────────────────────────────────
-- La firma cambia: se BORRA la vieja para que no quede una sobrecarga con sus
-- permisos (regla 4).
DROP FUNCTION IF EXISTS public.guardar_boleta_aguinaldo(integer, uuid, numeric, date, date, date, text, boolean, jsonb, text);
CREATE FUNCTION public.guardar_boleta_aguinaldo(p_anio integer, p_employee uuid, p_monto numeric, p_fecha_pago date, p_desde date, p_hasta date, p_archivo_url text, p_reemplazar boolean DEFAULT false, p_datos_leidos jsonb DEFAULT NULL::jsonb, p_nombre_archivo text DEFAULT NULL::text, p_concepto text DEFAULT 'aguinaldo')
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo      uuid := public.auth_employee_id();
  v_yo_nom  text;
  v_actual  public.aguinaldo_pagos;
  v_nuevo   public.aguinaldo_pagos;
  -- El nombre de archivo, la categoría del expediente y el título, por concepto.
  v_pref    text := CASE p_concepto WHEN 'quincena25' THEN 'quincena25' ELSE 'aguinaldo' END;
  v_cat     text := CASE p_concepto WHEN 'quincena25' THEN 'BOLETA_QUINCENA25_' ELSE 'BOLETA_AGUINALDO_' END || p_anio;
  v_titulo  text := CASE p_concepto WHEN 'quincena25' THEN 'Boleta de Quincena 25 ' ELSE 'Boleta de aguinaldo ' END || p_anio;
  v_docs    jsonb;
  v_prev    jsonb;
  v_hist    jsonb;
  v_hoy     text := to_char(now() AT TIME ZONE 'America/El_Salvador', 'YYYY-MM-DD');
BEGIN
  -- Cargar, y sólo para alguien dentro de su alcance.
  IF NOT coalesce((SELECT a.puede_cargar FROM public.aguinaldo_alcance() a), false)
     OR NOT coalesce(public.aguinaldo_puede_ver(p_employee), false) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_concepto IS NULL OR p_concepto NOT IN ('aguinaldo', 'quincena25') THEN
    RETURN json_build_object('ok', false, 'error', 'CONCEPTO_INVALIDO');
  END IF;
  IF p_anio IS NULL OR p_employee IS NULL OR p_monto IS NULL OR p_monto <= 0 OR nullif(btrim(p_archivo_url), '') IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'FALTAN_DATOS');
  END IF;
  -- La URL formato-public del bucket del expediente, en un host de Supabase, en
  -- la carpeta de ESA persona y con el nombre fijo de la boleta.
  IF p_archivo_url !~ ('^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/documents/employees/'
                       || p_employee::text || '/' || v_pref || '-' || p_anio || '-' || p_employee::text
                       || '(-[0-9]+)?\.(pdf|jpg|jpeg|png|webp)$') THEN
    RETURN json_build_object('ok', false, 'error', 'ARCHIVO_INVALIDO');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee) THEN
    RETURN json_build_object('ok', false, 'error', 'EMPLEADO_NO_EXISTE');
  END IF;

  -- Una a la vez por persona, concepto y año: dos pestañas no se pisan.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_pref || ':' || p_anio || ':' || p_employee, 0));

  SELECT * INTO v_actual FROM public.aguinaldo_pagos
   WHERE concepto = p_concepto AND anio = p_anio AND employee_id = p_employee AND reemplazado_el IS NULL;
  IF FOUND AND NOT coalesce(p_reemplazar, false) THEN
    RETURN json_build_object('ok', false, 'ya_tenia', true, 'actual', json_build_object(
      'monto', v_actual.monto, 'fecha_pago', v_actual.fecha_pago, 'archivo_url', v_actual.archivo,
      'subido_el', v_actual.created_at));
  END IF;
  IF FOUND THEN
    UPDATE public.aguinaldo_pagos SET reemplazado_el = now(), reemplazado_por = v_yo WHERE id = v_actual.id;
  END IF;

  INSERT INTO public.aguinaldo_pagos (concepto, anio, employee_id, monto, fecha_pago, periodo_desde, periodo_hasta,
                                      archivo, datos_leidos, creado_por)
  VALUES (p_concepto, p_anio, p_employee, round(p_monto, 2), p_fecha_pago, p_desde, p_hasta, p_archivo_url, p_datos_leidos, v_yo)
  RETURNING * INTO v_nuevo;

  -- El expediente: la misma forma que `documentoReemplazado` (portal y app).
  SELECT nombre_corto INTO v_yo_nom FROM public.employees WHERE id = v_yo;
  SELECT coalesce(employee_documents, '[]'::jsonb) INTO v_docs FROM public.employees WHERE id = p_employee FOR UPDATE;
  SELECT d INTO v_prev FROM jsonb_array_elements(v_docs) d WHERE d->>'category' = v_cat LIMIT 1;
  v_hist := coalesce(v_prev->'historial', '[]'::jsonb);
  IF v_prev IS NOT NULL AND v_prev->>'url' IS DISTINCT FROM p_archivo_url AND v_prev->>'url' IS NOT NULL THEN
    v_hist := (SELECT coalesce(jsonb_agg(h ORDER BY o), '[]'::jsonb) FROM (
                 SELECT h, o FROM jsonb_array_elements(
                   jsonb_build_array(jsonb_build_object('reemplazado_el', v_hoy, 'por', coalesce(v_yo_nom, ''),
                                                        'url', v_prev->>'url', 'file_name', coalesce(v_prev->>'file_name', ''),
                                                        'subido_por', coalesce(v_prev->>'subido_por', ''),
                                                        'subido_el', coalesce(v_prev->>'subido_el', '')))
                   || v_hist) WITH ORDINALITY x(h, o) ORDER BY o LIMIT 10) y);
  END IF;
  v_docs := (SELECT coalesce(jsonb_agg(d), '[]'::jsonb) FROM jsonb_array_elements(v_docs) d WHERE d->>'category' IS DISTINCT FROM v_cat)
            || jsonb_build_array(jsonb_build_object(
                 'category', v_cat, 'title', v_titulo,
                 'url', p_archivo_url, 'file_name', coalesce(p_nombre_archivo, ''),
                 'issue_date', coalesce(p_fecha_pago::text, ''), 'expiry_date', '',
                 'subido_por', coalesce(v_yo_nom, ''), 'subido_por_id', v_yo, 'subido_el', v_hoy,
                 'historial', v_hist));
  UPDATE public.employees SET employee_documents = v_docs WHERE id = p_employee;

  RETURN json_build_object('ok', true, 'ya_tenia', v_actual.id IS NOT NULL, 'id', v_nuevo.id);
END $function$
;
REVOKE EXECUTE ON FUNCTION public.guardar_boleta_aguinaldo(integer, uuid, numeric, date, date, date, text, boolean, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guardar_boleta_aguinaldo(integer, uuid, numeric, date, date, date, text, boolean, jsonb, text, text) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.boletas_aguinaldo(integer);
CREATE FUNCTION public.boletas_aguinaldo(p_anio integer, p_concepto text DEFAULT 'aguinaldo')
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
                    CASE WHEN p_concepto = 'quincena25'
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
END $function$
;
REVOKE EXECUTE ON FUNCTION public.boletas_aguinaldo(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.boletas_aguinaldo(integer, text) TO authenticated, service_role;

-- El archivo de la boleta lo ve quien ve a esa persona, para los dos conceptos.
DROP POLICY IF EXISTS documents_select_boleta_aguinaldo ON storage.objects;
CREATE POLICY documents_select_boleta_aguinaldo ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'documents'
         AND (name LIKE 'employees/%/aguinaldo-%' OR name LIKE 'employees/%/quincena25-%')
         AND public.aguinaldo_puede_ver_archivo(name));

-- ── Lo esperado por persona ────────────────────────────────────────────────
-- anio = el año del PAGO (enero). Corte: 14 de enero de ese año; ciclo desde
-- el 15 de enero del anterior. La misma forma que `aguinaldo_esperado`.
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
             public.quincena25_calculo(e.base_salary, e.hire_date, v_corte)
               - CASE WHEN v_salario THEN ARRAY[]::text[] ELSE ARRAY['salario_mensual'] END calculo,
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
                   'fecha_ingreso_posterior_a_baja', s.hire_date > s.fecha_baja,
                   'nota', s.nota)
                   ORDER BY s.fecha_baja), '[]'::json)
                   FROM public.aguinaldo_salidas(v_desde_bajas, v_corte) s WHERE v_todas AND NOT s.con_finiquito));
END $function$;

REVOKE EXECUTE ON FUNCTION public.quincena25_calculo(numeric, date, date), public.quincena25_ley() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.quincena25_calculo(numeric, date, date), public.quincena25_ley() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.quincena25_esperado(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.quincena25_esperado(integer) TO authenticated, service_role;
