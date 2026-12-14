SET lock_timeout = '5s';

-- Sin horario publicado no es día libre (recorrido de Integración, 2026-12-14).
-- 1) kiosco_opciones_de_marca: sin horario publicado ni cobertura, la entrada es
--    IN normal (caso ENTRADA_SIN_HORARIO), sin código. «Turno extra» queda sólo
--    para cuando el horario publicado dice libre.
-- 2) kiosco_marcar: esa entrada se anota con sinHorario y pendingHRReview, así
--    llega a «por revisar» del resumen de Talento Humano.
-- 3) kiosco_marcar: un IN_RETURN a menos de 2 minutos de un OUT_BUSINESS es un
--    doble escaneo y responde DUPLICADO.

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_opciones_de_marca(uuid,bigint,timestamptz)'::regprocedure);
  c1 constant text := $q$    ELSE
      v_ops := v_ops || jsonb_build_object('tipo','IN_EXTRA','caso','TURNO_EXTRA',$q$;
BEGIN
  IF v_def LIKE '%ENTRADA_SIN_HORARIO%' THEN
    RAISE NOTICE 'kiosco_opciones_de_marca: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1 THEN
    RAISE EXCEPTION 'kiosco_opciones_de_marca: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$    ELSIF v_dia IS NULL THEN
      -- Sin horario publicado no es día libre: entra normal y va a revisión.
      v_ops := v_ops || jsonb_build_object('tipo','IN','caso','ENTRADA_SIN_HORARIO','pide_autorizacion',false,'bandera',null,'pide_motivo',false,'minutos',null);
    ELSE
      v_ops := v_ops || jsonb_build_object('tipo','IN_EXTRA','caso','TURNO_EXTRA',$q$);
  EXECUTE v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_marcar(uuid,uuid,uuid,text,jsonb,timestamptz)'::regprocedure);
  c2 constant text := $q$    IF v_pide_aut THEN
        SELECT max(a.created_at) INTO v_aut_cuando$q$;
  c3 constant text := $q$    IF v_previo IS NOT NULL THEN
        RETURN json_build_object('ok', false, 'motivo', 'DUPLICADO', 'previo', v_previo);$q$;
  c4 constant text := $q$               OR v_detalles ? 'salidaTemprana'$q$;
BEGIN
  IF v_def LIKE '%ENTRADA_SIN_HORARIO%' THEN
    RAISE NOTICE 'kiosco_marcar: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c2, ''))) / length(c2) <> 1
     OR (length(v_def) - length(replace(v_def, c3, ''))) / length(c3) <> 1
     OR (length(v_def) - length(replace(v_def, c4, ''))) / length(c4) <> 1 THEN
    RAISE EXCEPTION 'kiosco_marcar: un trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c2, $q$    IF v_op->>'caso' = 'ENTRADA_SIN_HORARIO' THEN
        v_detalles := v_detalles || jsonb_build_object('sinHorario', true, 'pendingHRReview', true)
                || CASE WHEN v_detalles ? 'skipReason' THEN '{}'::jsonb
                        ELSE jsonb_build_object('skipReason', 'Sin horario publicado') END;
    END IF;
    IF v_pide_aut THEN
        SELECT max(a.created_at) INTO v_aut_cuando$q$);
  v_def := replace(v_def, c3, $q$    -- Regreso a menos de 2 minutos de salir a gestión: también doble escaneo.
    IF v_previo IS NULL AND p_tipo = 'IN_RETURN' THEN
        SELECT max(a.timestamp) INTO v_previo
          FROM public.attendance a
         WHERE a.employee_id = p_employee_id
           AND a.type = 'OUT_BUSINESS'
           AND a.timestamp > v_momento - interval '2 minutes'
           AND a.timestamp <= v_momento;
    END IF;

    IF v_previo IS NOT NULL THEN
        RETURN json_build_object('ok', false, 'motivo', 'DUPLICADO', 'previo', v_previo);$q$);
  v_def := replace(v_def, c4, $q$               OR v_detalles ? 'salidaTemprana' OR v_detalles ? 'sinHorario'$q$);
  EXECUTE v_def;
END $$;
