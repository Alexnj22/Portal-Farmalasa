SET lock_timeout = '5s';

-- Un Jefe/a o Subjefe/a de Sala siempre puede seguir sin código (decisión del
-- usuario, 2026-12-14). A un jefe no lo autoriza otro jefe: sólo el código SU
-- de Talento Humano. Antes, con el otro jefe en turno quedaba trabado. Ahora
-- marca, y la marca queda pendiente de revisión (sinAutorizacionServidor +
-- pendingHRReview), así que sale en «por revisar» del resumen de Talento Humano.

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_opciones_de_marca(uuid,bigint,timestamptz)'::regprocedure);
  c1 constant text := $q$  v_omitir := NOT EXISTS ($q$;
BEGIN
  IF v_def LIKE '%jefe o subjefe: siempre%' THEN
    RAISE NOTICE 'kiosco_opciones_de_marca: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1 THEN
    RAISE EXCEPTION 'kiosco_opciones_de_marca: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$  -- Un jefe o subjefe: siempre puede seguir sin código (va a revisión de TH).
  v_omitir := EXISTS (SELECT 1 FROM public.employees y
                       WHERE y.id = p_employee_id AND (y.role_id IN (19, 20) OR y.secondary_role_id IN (19, 20)))
    OR NOT EXISTS ($q$);
  EXECUTE v_def;
END $$;
