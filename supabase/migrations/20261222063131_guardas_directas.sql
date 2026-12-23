-- La misma falla que guardas_sin_empleado.sql, escrita dentro de siete funciones:
-- comparan la sucursal ellas mismas y, sin empleado, la comparación da NULL y no frena.
-- Quien tiene sucursal recibe lo mismo que antes; el servidor y los cron también.
-- PREPARADO, SIN APLICAR. Parte de la definición VIVA; repetirlo no cambia nada.
SET lock_timeout = '5s';

DO $mig$
DECLARE
  k record; v_def text; v_nueva text; v_n int;
  -- Lo que vale la comparación cuando no hay sucursal: pasa sólo el servidor.
  c_pasa   constant text := 'coalesce(auth.role(), '''') NOT IN (''authenticated'', ''anon'')';
  c_frena  constant text := 'coalesce(auth.role(), '''') IN (''authenticated'', ''anon'')';
  c_propia constant text := 'p_branch_id = (SELECT public.auth_employee_branch_id())';
  c_bodega constant text := ' IN (SELECT id FROM public.branches WHERE type = ''BODEGA'')';
BEGIN
  FOR k IN SELECT * FROM (VALUES
      ('public.apartado_opciones(bigint,bigint,integer,integer)', c_propia, 1, c_pasa),
      ('public.encargo_en_sucursal_crear(bigint,bigint,bigint,text,integer,integer,text)', c_propia, 1, c_pasa),
      ('public.encargo_nuevo_en_sucursal_crear(bigint,bigint,text,integer,text,jsonb,text)', c_propia, 1, c_pasa),
      ('public.encargos_en_sucursal_crear(bigint,bigint,jsonb,text)', c_propia, 1, c_pasa),
      ('public.encargo_vincular_producto(bigint,bigint)', '(SELECT public.auth_employee_branch_id())' || c_bodega, 1, c_pasa),
      ('public.encargos_de_sucursal(bigint,boolean)', 'p_branch_id = public.auth_employee_branch_id()', 1, c_pasa),
      ('public.encargos_de_sucursal(bigint,boolean)', 'public.auth_employee_branch_id()' || c_bodega, 2, c_pasa),
      ('public.consulta_existencia_para_contar(uuid)', 's.branch_id <> public.auth_employee_branch_id()', 1, c_frena)
    ) AS t(f, ancla, veces, sin_sucursal) LOOP
    v_def := pg_get_functiondef(k.f::regprocedure);
    v_nueva := 'coalesce(' || k.ancla || ', ' || k.sin_sucursal || ')';
    IF position(v_nueva IN v_def) > 0 THEN CONTINUE; END IF;
    v_n := (length(v_def) - length(replace(v_def, k.ancla, ''))) / length(k.ancla);
    IF v_n <> k.veces THEN
      RAISE EXCEPTION '% cambió: la comparación aparece % veces y no %', k.f, v_n, k.veces;
    END IF;
    EXECUTE replace(v_def, k.ancla, v_nueva);
  END LOOP;
END $mig$;
