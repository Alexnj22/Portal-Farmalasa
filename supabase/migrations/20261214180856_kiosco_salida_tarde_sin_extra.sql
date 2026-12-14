SET lock_timeout = '5s';
-- SALIDA_TARDE sin reclamar el tiempo extra (pedido de Diseño, 2026-12-14):
-- «No, guardar mi hora de salida» manda OUT sin `authorizedLate`, ajustado a
-- la hora de fin. No reclama nada, así que no pide código. Con
-- `authorizedLate` sí lo pide, como siempre. Se anota `salidaTardeSinExtra`.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_marcar'::regproc);
  c1 constant text := $q$               OR (public.sec_exige('kiosco_tipo_del_servidor') AND coalesce((v_op->>'pide_autorizacion')::boolean, false))$q$;
  c2 constant text := $q$    IF v_pide_aut THEN
        SELECT max(a.created_at) INTO v_aut_cuando$q$;
BEGIN
  -- Idempotente: si ya se aplicó (p. ej. el entorno de pruebas al ponerse al
  -- día), no se vuelve a pegar.
  IF v_def LIKE '%salidaTardeSinExtra%' THEN
    RAISE NOTICE 'kiosco_marcar ya acepta la salida tarde sin extra';
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1
     OR (length(v_def) - length(replace(v_def, c2, ''))) / length(c2) <> 1 THEN
    RAISE EXCEPTION 'kiosco_marcar: un trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$               OR (public.sec_exige('kiosco_tipo_del_servidor') AND coalesce((v_op->>'pide_autorizacion')::boolean, false)
                   AND NOT (v_op->>'caso' = 'SALIDA_TARDE'
                            AND coalesce(v_detalles ->> 'authorizedLate', '') IN ('', 'false', '0')))$q$);
  v_def := replace(v_def, c2, $q$    IF v_op->>'caso' = 'SALIDA_TARDE' AND coalesce(v_detalles ->> 'authorizedLate', '') IN ('', 'false', '0') THEN
        v_detalles := v_detalles || jsonb_build_object('salidaTardeSinExtra', true);
    END IF;
    IF v_pide_aut THEN
        SELECT max(a.created_at) INTO v_aut_cuando$q$);
  EXECUTE v_def;
END $$;
