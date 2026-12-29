-- Quien está de apoyo recibe los avisos de la sucursal donde apoya: la respuesta
-- a un traslado, la de un envío y lo que apareció. Mientras dura el apoyo no
-- recibe los de la suya, salvo lo que haya pedido o enviado esa persona.
-- Y en la búsqueda de productos, «aquí» es la sucursal donde está.
SET lock_timeout = '5s';

DO $m$
DECLARE r record; v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.notificar_resolucion_envio()', '5dc7c75ee1c2924c93d154017efbbe21', 'f7d034f4737cdc20f4a46ba17a13af05',
       $a$(e.branch_id = v_org
                AND (public.rango_de_empleado(e.id) BETWEEN 1 AND 2
$a$,
       $b$(coalesce(public.sala_de_apoyo_vigente(e.id), e.branch_id) = v_org
                AND (public.rango_de_empleado(e.id) BETWEEN 1 AND 2
                     OR public.sala_de_apoyo_vigente(e.id) = v_org
$b$),
      ('public.notificar_resolucion_traslado()', '18ebb4a10e07ed0178556ce0bfbac191', '6e10bda38d712da12d390b3d279ac935',
       $a$(e.branch_id = v_branch
                AND (public.rango_de_empleado(e.id) BETWEEN 1 AND 2
$a$,
       $b$(coalesce(public.sala_de_apoyo_vigente(e.id), e.branch_id) = v_branch
                AND (public.rango_de_empleado(e.id) BETWEEN 1 AND 2
                     OR public.sala_de_apoyo_vigente(e.id) = v_branch
$b$),
      ('public.resolver_envio_aparecido(uuid, uuid)', 'e2c3cc7caddbfc1e2804d9d2437c1f3c', '395575e418a755d0f812d7b0c2b422a7',
       $a$(e.branch_id = v_org
                AND (public.rango_de_empleado(e.id) BETWEEN 1 AND 2
$a$,
       $b$(coalesce(public.sala_de_apoyo_vigente(e.id), e.branch_id) = v_org
                AND (public.rango_de_empleado(e.id) BETWEEN 1 AND 2
                     OR public.sala_de_apoyo_vigente(e.id) = v_org
$b$),
      ('public.salvi_producto_json(text)', 'f0524a70cec617d6ffcda373c6b16fd3', '0447990f0ae9419434c68920a4ebc336',
       $a$SELECT e.branch_id INTO v_mia$a$,
       $b$SELECT coalesce(public.sala_de_apoyo_vigente(e.id), e.branch_id) INTO v_mia$b$)
    ) AS t(f, antes, despues, viejo, nuevo)
  LOOP
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.f::regprocedure) IS DISTINCT FROM r.antes THEN
      RAISE EXCEPTION '% cambió: parte de la definición viva.', r.f;
    END IF;
    v_def := replace(pg_get_functiondef(r.f::regprocedure), r.viejo, r.nuevo);
    EXECUTE v_def;
    IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = r.f::regprocedure) IS DISTINCT FROM r.despues THEN
      RAISE EXCEPTION '% no quedó como se esperaba.', r.f;
    END IF;
  END LOOP;
END $m$;
