-- Una cuenta sin empleado no tiene sucursal, y estas tres guardas le contestaban
-- NULL en vez de «no». `IF NOT guarda(...)` con NULL no frena: entraba a las
-- reservas y encargos de cualquier sucursal (2026-12-22).
-- Quien tiene sucursal o permiso recibe exactamente lo mismo que antes. El
-- servidor y los cron (sin sesión de persona) también: hoy pasan con NULL.
-- PREPARADO, SIN APLICAR. Parte de la definición VIVA; repetirlo no cambia nada.
SET lock_timeout = '5s';

DO $mig$
DECLARE
  f regprocedure; v_def text; v_src text; v_expr text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.reserva_puede_manejar(bigint)', 'public.encargo_puede_manejar(bigint)',
                           'public.inyeccion_al_alcance(bigint,bigint)']::regprocedure[] LOOP
    v_def := pg_get_functiondef(f);
    SELECT prosrc INTO v_src FROM pg_proc WHERE oid = f;
    IF position('sin empleado = no' IN v_src) > 0 THEN CONTINUE; END IF;
    v_expr := (regexp_match(v_src, '^\s*SELECT\s+(.*?);\s*$'))[1];
    IF v_expr IS NULL OR position(';' IN v_expr) > 0 THEN
      RAISE EXCEPTION '% cambió: no es un solo SELECT', f;
    END IF;
    EXECUTE replace(v_def, v_src, E'\n  -- sin empleado = no\n  SELECT coalesce((' || v_expr
      || E'),\n    coalesce(auth.role(), '''') NOT IN (''authenticated'', ''anon''));\n');
  END LOOP;
END $mig$;
