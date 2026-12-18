-- Finiquitos leídos y confirmados.
--
-- Usuario, 2026-12-18: el aguinaldo de quien salió «lo tienen en el
-- finiquito, de ahi se debe tomar el dato», y sobre cómo: «que lo lea,
-- siempre de ahora en adelante». Todo finiquito que se suba se lee (edge
-- `leer-finiquito`, que NO guarda) y una persona confirma el desglose
-- (`confirmar_finiquito`). Lo que vale es lo CONFIRMADO, nunca lo leído.
--
-- Tabla propia ligada al DOCUMENTO, no metadata de la baja: una baja editada
-- crea un evento nuevo y deja el anterior `SUPERSEDED`, y el PDF queda colgado
-- del evento original. Ligado al documento, el desglose no se mueve.
-- Append-only: corregir una confirmación deja la anterior con
-- `reemplazado_el`. Se escribe sólo por la función (staff_detail can_edit,
-- el mismo permiso con el que la pantalla de baja escribe la baja).
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.finiquitos (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at          timestamptz NOT NULL DEFAULT now(),
  employee_id         uuid NOT NULL REFERENCES public.employees(id),
  documento_id        uuid NOT NULL REFERENCES public.employee_documents(id),
  evento_id           uuid REFERENCES public.employee_events(id),
  leido               jsonb,
  -- Lo confirmado. NULL = el papel no lo dice.
  salario_pendiente   numeric(12,2),
  vacaciones          numeric(12,2),
  aguinaldo           numeric(12,2),
  indemnizacion       numeric(12,2),
  prestacion_renuncia numeric(12,2),
  otros               jsonb NOT NULL DEFAULT '[]',
  descuentos          jsonb NOT NULL DEFAULT '[]',
  total               numeric(12,2),
  fecha_pago          date,
  nombre_en_documento text,
  monto_acordado      numeric(12,2),
  confirmado_por      uuid NOT NULL REFERENCES public.employees(id),
  confirmado_at       timestamptz NOT NULL DEFAULT now(),
  reemplazado_el      timestamptz,
  reemplazado_por     bigint REFERENCES public.finiquitos(id),
  CHECK (coalesce(salario_pendiente, 0) >= 0 AND coalesce(vacaciones, 0) >= 0 AND coalesce(aguinaldo, 0) >= 0
     AND coalesce(indemnizacion, 0) >= 0 AND coalesce(prestacion_renuncia, 0) >= 0 AND coalesce(total, 0) >= 0),
  CHECK (jsonb_typeof(otros) = 'array' AND jsonb_typeof(descuentos) = 'array')
);
CREATE INDEX IF NOT EXISTS finiquitos_employee_idx ON public.finiquitos (employee_id);
CREATE INDEX IF NOT EXISTS finiquitos_documento_idx ON public.finiquitos (documento_id);
CREATE INDEX IF NOT EXISTS finiquitos_evento_idx ON public.finiquitos (evento_id);
CREATE INDEX IF NOT EXISTS finiquitos_reemplazado_por_idx ON public.finiquitos (reemplazado_por);
CREATE UNIQUE INDEX IF NOT EXISTS finiquitos_vigente_por_documento ON public.finiquitos (documento_id) WHERE reemplazado_el IS NULL;

ALTER TABLE public.finiquitos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS finiquitos_select ON public.finiquitos;
CREATE POLICY finiquitos_select ON public.finiquitos FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('staff_detail', 'can_view')));
REVOKE ALL ON public.finiquitos FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.finiquitos FROM authenticated;

-- Un monto del desglose: número o texto numérico ≥ 0; null si no viene. Un
-- valor que no es número, o negativo, LANZA: no se guarda un desglose roto.
CREATE OR REPLACE FUNCTION public.finiquito_monto(p jsonb, p_clave text)
 RETURNS numeric
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v numeric;
BEGIN
  IF p IS NULL OR p->p_clave IS NULL OR jsonb_typeof(p->p_clave) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(p->p_clave) = 'number' THEN v := (p->>p_clave)::numeric;
  ELSE v := public.aguinaldo_numero(p->>p_clave); END IF;
  IF v IS NULL OR v < 0 THEN
    RAISE EXCEPTION 'MONTO_INVALIDO: %', p_clave USING ERRCODE = '22023';
  END IF;
  RETURN round(v, 2);
END $function$;

-- Lista de {concepto, monto}: cada monto ≥ 0 y concepto con texto.
CREATE OR REPLACE FUNCTION public.finiquito_lista(p jsonb, p_clave text)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v jsonb := coalesce(p->p_clave, '[]'::jsonb); x jsonb; r jsonb := '[]';
BEGIN
  IF jsonb_typeof(v) = 'null' THEN RETURN '[]'; END IF;
  IF jsonb_typeof(v) <> 'array' THEN RAISE EXCEPTION 'LISTA_INVALIDA: %', p_clave USING ERRCODE = '22023'; END IF;
  FOR x IN SELECT e FROM jsonb_array_elements(v) e LOOP
    IF jsonb_typeof(x) <> 'object' OR nullif(btrim(coalesce(x->>'concepto', '')), '') IS NULL THEN
      RAISE EXCEPTION 'LISTA_INVALIDA: %', p_clave USING ERRCODE = '22023';
    END IF;
    r := r || jsonb_build_array(jsonb_build_object('concepto', left(btrim(x->>'concepto'), 200),
                                                   'monto', public.finiquito_monto(x, 'monto')));
  END LOOP;
  RETURN r;
END $function$;

-- La baja a la que pertenece un documento, y su `montoAcordado` VIGENTE (de
-- la versión no reemplazada de esa baja, no de la que tiene el archivo).
CREATE OR REPLACE FUNCTION public.finiquito_baja_del_documento(p_documento uuid)
 RETURNS TABLE (employee_id uuid, evento_id uuid, fecha_baja date, monto_acordado numeric, con_finiquito boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT d.employee_id, o.id, o.date,
         public.aguinaldo_numero(v.metadata->>'montoAcordado'),
         coalesce((v.metadata->>'hasFiniquito')::boolean, false)
    FROM public.employee_documents d
    JOIN public.employee_events o ON o.id = d.event_id AND o.type = 'TERMINATION'
    LEFT JOIN LATERAL (SELECT x.* FROM public.employee_events x
                        WHERE x.employee_id = d.employee_id AND x.type = 'TERMINATION' AND x.date = o.date
                          AND coalesce(x.metadata->>'status', '') <> 'SUPERSEDED'
                        ORDER BY x.created_at DESC LIMIT 1) v ON true
   WHERE d.id = p_documento;
$function$;

CREATE OR REPLACE FUNCTION public.confirmar_finiquito(p_documento uuid, p_rubros jsonb, p_leido jsonb DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo    uuid := (SELECT public.auth_employee_id());
  v_baja  record;
  v_prev  bigint;
  v_fila  public.finiquitos%ROWTYPE;
BEGIN
  IF v_yo IS NULL OR NOT (SELECT public.auth_can_edit_any(ARRAY['staff_detail'])) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  -- Lo que el lector dijo que NO es un finiquito no se confirma.
  IF (p_leido->>'es_finiquito') = 'false' THEN
    RAISE EXCEPTION 'NO_ES_FINIQUITO' USING ERRCODE = '22023';
  END IF;
  IF p_rubros IS NULL OR jsonb_typeof(p_rubros) <> 'object' THEN
    RAISE EXCEPTION 'RUBROS_INVALIDOS' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_baja FROM public.finiquito_baja_del_documento(p_documento);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DOCUMENTO_SIN_BAJA' USING ERRCODE = 'P0002';
  END IF;

  SELECT f.id INTO v_prev FROM public.finiquitos f
   WHERE f.documento_id = p_documento AND f.reemplazado_el IS NULL FOR UPDATE;
  IF v_prev IS NOT NULL THEN
    UPDATE public.finiquitos SET reemplazado_el = now() WHERE id = v_prev;
  END IF;

  INSERT INTO public.finiquitos (employee_id, documento_id, evento_id, leido,
    salario_pendiente, vacaciones, aguinaldo, indemnizacion, prestacion_renuncia, otros, descuentos, total,
    fecha_pago, nombre_en_documento, monto_acordado, confirmado_por)
  VALUES (v_baja.employee_id, p_documento, v_baja.evento_id, p_leido,
    public.finiquito_monto(p_rubros, 'salario_pendiente'), public.finiquito_monto(p_rubros, 'vacaciones'),
    public.finiquito_monto(p_rubros, 'aguinaldo'), public.finiquito_monto(p_rubros, 'indemnizacion'),
    public.finiquito_monto(p_rubros, 'prestacion_renuncia'),
    public.finiquito_lista(p_rubros, 'otros'), public.finiquito_lista(p_rubros, 'descuentos'),
    public.finiquito_monto(p_rubros, 'total'),
    CASE WHEN coalesce(p_rubros->>'fecha_pago', '') ~ '^\d{4}-\d{2}-\d{2}$' THEN (p_rubros->>'fecha_pago')::date END,
    left(nullif(btrim(coalesce(p_rubros->>'nombre_en_documento', '')), ''), 200),
    v_baja.monto_acordado, v_yo)
  RETURNING * INTO v_fila;

  IF v_prev IS NOT NULL THEN
    UPDATE public.finiquitos SET reemplazado_por = v_fila.id WHERE id = v_prev;
  END IF;

  RETURN json_build_object(
    'id', v_fila.id, 'employee_id', v_fila.employee_id, 'documento_id', v_fila.documento_id,
    'aguinaldo', v_fila.aguinaldo, 'total', v_fila.total, 'monto_acordado', v_fila.monto_acordado,
    'cuadra_con_acordado', CASE WHEN v_fila.total IS NOT NULL AND v_fila.monto_acordado IS NOT NULL
                                THEN abs(v_fila.total - v_fila.monto_acordado) < 0.01 END,
    'reemplazo', v_prev IS NOT NULL);
END $function$;

-- Las bajas con finiquito (`hasFiniquito`) cuyo documento no tiene un desglose
-- confirmado: lo que TH tiene que leer. Con o sin PDF (sin PDF no se puede leer
-- y se dice).
CREATE OR REPLACE FUNCTION public.finiquitos_por_confirmar()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('staff_detail', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object(
            'employee_id', e.id, 'nombre_corto', e.nombre_corto, 'codigo', e.code,
            'fecha_baja', v.date, 'motivo_baja', v.metadata->>'terminationReason',
            'monto_acordado', public.aguinaldo_numero(v.metadata->>'montoAcordado'),
            'documentos', docs.lista) ORDER BY v.date DESC), '[]'::json)
     FROM (SELECT DISTINCT ON (x.employee_id, x.date) x.*
             FROM public.employee_events x
            WHERE x.type = 'TERMINATION' AND coalesce(x.metadata->>'applyStatus', '') = 'APPLIED'
              AND coalesce(x.metadata->>'status', '') <> 'SUPERSEDED'
              AND coalesce((x.metadata->>'hasFiniquito')::boolean, false)
            ORDER BY x.employee_id, x.date, x.created_at DESC) v
     JOIN public.employees e ON e.id = v.employee_id
     CROSS JOIN LATERAL (
       SELECT coalesce(json_agg(json_build_object('id', d.id, 'nombre', d.name, 'url', d.url) ORDER BY d.created_at), '[]'::json) lista,
              bool_or(EXISTS (SELECT 1 FROM public.finiquitos f WHERE f.documento_id = d.id AND f.reemplazado_el IS NULL)) confirmado
         FROM public.employee_documents d
        WHERE d.employee_id = e.id
          AND d.event_id IN (SELECT y.id FROM public.employee_events y
                              WHERE y.employee_id = e.id AND y.type = 'TERMINATION' AND y.date = v.date)) docs
    WHERE NOT coalesce(docs.confirmado, false));
END $function$;

-- ── El aguinaldo de quien salió, del finiquito CONFIRMADO ──────────────────
DROP FUNCTION IF EXISTS public.aguinaldo_salidas(date, date);
CREATE FUNCTION public.aguinaldo_salidas(p_desde date, p_hasta date)
 RETURNS TABLE (employee_id uuid, nombre_corto text, codigo text, hire_date date, fecha_baja date,
                motivo_baja text, nota text, con_finiquito boolean, documentos json,
                aguinaldo numeric, total numeric, monto_acordado numeric, confirmado_por_nombre text, confirmado_at timestamptz)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT e.id, e.nombre_corto, e.code, e.hire_date, ev.date, ev.metadata->>'terminationReason', ev.metadata->>'note',
         coalesce((ev.metadata->>'hasFiniquito')::boolean, false),
         (SELECT coalesce(json_agg(json_build_object('id', d.id, 'nombre', d.name, 'url', d.url) ORDER BY d.created_at), '[]'::json)
            FROM public.employee_documents d WHERE d.id = ANY (docs.ids)),
         f.aguinaldo, f.total, coalesce(f.monto_acordado, public.aguinaldo_numero(ev.metadata->>'montoAcordado')),
         c.nombre_corto, f.confirmado_at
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

REVOKE EXECUTE ON FUNCTION public.finiquito_monto(jsonb, text), public.finiquito_lista(jsonb, text),
  public.finiquito_baja_del_documento(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finiquito_monto(jsonb, text), public.finiquito_lista(jsonb, text),
  public.finiquito_baja_del_documento(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.confirmar_finiquito(uuid, jsonb, jsonb), public.finiquitos_por_confirmar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirmar_finiquito(uuid, jsonb, jsonb), public.finiquitos_por_confirmar() TO authenticated, service_role;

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
