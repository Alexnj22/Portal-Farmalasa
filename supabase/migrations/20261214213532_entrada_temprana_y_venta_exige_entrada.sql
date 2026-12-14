SET lock_timeout = '5s';

-- Decisiones del usuario (2026-12-14):
-- 1) Entrada más de 30 min antes del turno: dos opciones en el kiosco.
--    · «Tu tiempo empieza a contar a las <inicio>»: sin código; la marca lleva
--      cuentaDesdeTurno y la jornada se cuenta desde el inicio del turno.
--    · «Pedí entrada anticipada»: con el código, y cuenta desde que marca.
-- 2) Si te toca trabajar hoy y no tienes la entrada marcada, el portal no te
--    deja vender. Se instala en observar (anota en audit_logs) y pasa a exigir
--    con el arranque de asistencia (1-ene): interruptor
--    `venta_exige_entrada_marcada`.

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_opciones_de_marca(uuid,bigint,timestamptz)'::regprocedure);
  c1 constant text := $q$        v_ops := v_ops || jsonb_build_object('tipo','IN','caso','ENTRADA_TEMPRANA','pide_autorizacion',true,'bandera','authorizedEarly','pide_motivo',false,'minutos',v_min);$q$;
BEGIN
  IF v_def LIKE '%ENTRADA_TEMPRANA_DESDE_TURNO%' THEN
    RAISE NOTICE 'kiosco_opciones_de_marca: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1 THEN
    RAISE EXCEPTION 'kiosco_opciones_de_marca: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$        -- Sin código, su tiempo cuenta desde el inicio del turno; con el código
        -- (entrada anticipada), desde que marca.
        v_ops := v_ops || jsonb_build_object('tipo','IN','caso','ENTRADA_TEMPRANA_DESDE_TURNO','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',v_min,
                                             'cuenta_desde', left(v_turno->>'inicio', 5));
        v_ops := v_ops || jsonb_build_object('tipo','IN','caso','ENTRADA_TEMPRANA','pide_autorizacion',true,'bandera','authorizedEarly','pide_motivo',false,'minutos',v_min);$q$);
  EXECUTE v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_marcar(uuid,uuid,uuid,text,jsonb,timestamptz)'::regprocedure);
  c1 constant text := $q$            SELECT x INTO v_op FROM jsonb_array_elements(v_opc->'opciones') x
             WHERE x->>'tipo' = p_tipo LIMIT 1;$q$;
  c2 constant text := $q$    IF v_op->>'caso' = 'ENTRADA_SIN_HORARIO' THEN$q$;
BEGIN
  IF v_def LIKE '%ENTRADA_TEMPRANA_DESDE_TURNO%' THEN
    RAISE NOTICE 'kiosco_marcar: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1
     OR (length(v_def) - length(replace(v_def, c2, ''))) / length(c2) <> 1 THEN
    RAISE EXCEPTION 'kiosco_marcar: un trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$            -- Dos opciones del mismo tipo: la que pide la bandera que mandó el
            -- frente; si no mandó ninguna, la que no pide código.
            SELECT x INTO v_op FROM jsonb_array_elements(v_opc->'opciones') x
             WHERE x->>'tipo' = p_tipo
             ORDER BY (nullif(x->>'bandera', '') IS NOT NULL
                       AND coalesce(v_detalles ->> (x->>'bandera'), '') NOT IN ('', 'false', '0')) DESC,
                      coalesce((x->>'pide_autorizacion')::boolean, false)
             LIMIT 1;$q$);
  v_def := replace(v_def, c2, $q$    IF v_op->>'caso' = 'ENTRADA_TEMPRANA_DESDE_TURNO' THEN
        v_detalles := v_detalles || jsonb_build_object('cuentaDesdeTurno', true, 'cuentaDesde', v_op->>'cuenta_desde');
    END IF;
    IF v_op->>'caso' = 'ENTRADA_SIN_HORARIO' THEN$q$);
  EXECUTE v_def;
END $$;

INSERT INTO public.security_config (key, estado, nota)
VALUES ('venta_exige_entrada_marcada', 'observar',
        'Quien tiene turno hoy y no tiene la entrada marcada no puede preparar una venta. Pasa a exigir con el arranque de asistencia (1-ene).')
ON CONFLICT (key) DO NOTHING;

-- ¿Puede vender ahora? Con turno hoy, hace falta un tramo abierto (la última
-- marca de las últimas 16 h es una entrada o un regreso). Sin horario publicado
-- o en su día libre no se frena. En observar sólo se anota.
CREATE OR REPLACE FUNCTION public.asistencia_exigir_entrada(p_employee uuid, p_que text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_local timestamp := now() AT TIME ZONE 'America/El_Salvador';
  v_dow   int := extract(dow FROM v_local)::int;
  v_dia   jsonb;
  v_turno jsonb;
  v_ult   text;
  v_msg   text;
BEGIN
  v_dia := coalesce(
    (SELECT c.schedule_data FROM public.schedule_coverage c
      WHERE c.employee_id = p_employee AND c.week_start_date = date_trunc('week', v_local)::date
        AND c.day_of_week = v_dow LIMIT 1),
    (SELECT r.schedule_data -> v_dow::text FROM public.employee_rosters r
      WHERE r.employee_id = p_employee AND r.week_start_date = date_trunc('week', v_local)::date
        AND r.status = 'PUBLISHED' LIMIT 1));
  IF v_dia IS NULL THEN RETURN; END IF;
  v_turno := public.turno_del_dia(v_dia,
    (SELECT to_jsonb(s) FROM public.shifts s
      WHERE s.id::text = coalesce(v_dia ->> 'shiftId', v_dia ->> 'shift_id')));
  IF NOT coalesce((v_turno->>'trabaja')::boolean, false) THEN RETURN; END IF;

  SELECT a.type INTO v_ult FROM public.attendance a
   WHERE a.employee_id = p_employee AND a.timestamp > now() - interval '16 hours' AND a.timestamp <= now()
   ORDER BY a.timestamp DESC, a.id DESC LIMIT 1;
  IF v_ult IN ('IN', 'IN_LUNCH', 'IN_LACTATION', 'IN_RETURN', 'IN_EXTRA') THEN RETURN; END IF;

  v_msg := CASE
    WHEN v_ult IN ('OUT_LUNCH', 'OUT_LACTATION') THEN 'Estás en tu pausa. Marca tu regreso primero.'
    WHEN v_ult IN ('OUT_BUSINESS', 'OUT_EARLY') THEN 'Marca tu regreso primero.'
    WHEN v_ult IN ('OUT', 'OUT_EXTRA') THEN 'Ya marcaste tu salida. Marca tu entrada para seguir.'
    ELSE 'Marca tu entrada primero.' END;

  IF public.sec_exige('venta_exige_entrada_marcada') THEN
    RAISE EXCEPTION '%', v_msg USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity)
  VALUES (p_employee, (SELECT e.name FROM public.employees e WHERE e.id = p_employee),
          'VENTA_SIN_ENTRADA_MARCADA', p_employee::text,
          jsonb_build_object('que', p_que, 'ultima_marca', v_ult, 'turno_inicio', v_turno->>'inicio'),
          'SYSTEM', 'WARNING');
END $function$;

REVOKE EXECUTE ON FUNCTION public.asistencia_exigir_entrada(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asistencia_exigir_entrada(uuid, text) TO service_role;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_directa_preparar(uuid,bigint,bigint,text,text,jsonb,bigint,text,text,integer,numeric,bigint,numeric,bigint,bigint)'::regprocedure);
  c1 constant text := $q$    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lineas) NOT BETWEEN 1 AND 30 THEN$q$;
BEGIN
  IF v_def LIKE '%asistencia_exigir_entrada%' THEN
    RAISE NOTICE 'preventa_directa_preparar: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1 THEN
    RAISE EXCEPTION 'preventa_directa_preparar: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  -- Con turno hoy, sin la entrada marcada no se vende (2026-12-14).
  PERFORM public.asistencia_exigir_entrada(p_employee, 'preventa');
  IF jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lineas) NOT BETWEEN 1 AND 30 THEN$q$);
  EXECUTE v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_preparar(uuid,bigint[])'::regprocedure);
  c1 constant text := $q$  IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_reservas IS NULL$q$;
BEGIN
  IF v_def LIKE '%asistencia_exigir_entrada%' THEN
    RAISE NOTICE 'preventa_preparar: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1 THEN
    RAISE EXCEPTION 'preventa_preparar: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$  IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  -- Con turno hoy, sin la entrada marcada no se vende (2026-12-14).
  PERFORM public.asistencia_exigir_entrada(p_employee, 'reserva');
  IF p_reservas IS NULL$q$);
  EXECUTE v_def;
END $$;
