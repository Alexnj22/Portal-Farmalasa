-- Traslado sin aprobar por más de 2 horas: le llega sólo a las dos sucursales
-- del traslado y dice qué es, quién lo pidió o lo envió, por qué y desde cuándo.
SET lock_timeout = '5s';

DO $g$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.avisar_traslados_sin_aprobar_2h()'::regprocedure) <> 'efb575d36429bd0d0a8546029c21d33b' THEN
    RAISE EXCEPTION 'avisar_traslados_sin_aprobar_2h cambió: parte de la definición viva.';
  END IF;
END $g$;

-- A quién se le avisa en una sucursal. Bodega no tiene jefe de sucursal: van
-- Compras y Logística y los auxiliares. Si no hay jefatura activa, el personal
-- de turno. El apoyo vigente manda sobre la ficha.
CREATE FUNCTION public.destinatarios_de_traslado_en_espera(p_branch_id integer) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE
  v        uuid[];
  v_cargos text[] := CASE WHEN EXISTS (SELECT 1 FROM public.erp_sucursal_map m WHERE m.branch_id = p_branch_id AND m.es_bodega)
                          THEN ARRAY['Jefe/a de Compras y Logistica', 'Auxiliar de Bodega']
                          ELSE ARRAY['Jefe/a de Sala', 'Subjefe/a de Sala'] END;
BEGIN
  SELECT array_agg(e.id) INTO v
    FROM public.employees e
    JOIN public.roles r ON r.id = coalesce(public.cargo_de_apoyo_vigente(e.id), e.role_id)
   WHERE e.status = 'ACTIVO'
     AND coalesce(public.sala_de_apoyo_vigente(e.id), e.branch_id::integer) = p_branch_id
     AND r.name = ANY (v_cargos);
  IF v IS NULL THEN
    SELECT array_agg(t.employee_id) INTO v
      FROM public.empleados_en_turno(p_branch_id) t
     WHERE coalesce(public.sala_de_apoyo_vigente(t.employee_id), p_branch_id) = p_branch_id;
  END IF;
  RETURN v;
END $f$;
REVOKE EXECUTE ON FUNCTION public.destinatarios_de_traslado_en_espera(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.destinatarios_de_traslado_en_espera(integer) TO service_role;

-- «4 blísteres x 10», «1 caja»: la cantidad como se dice.
CREATE FUNCTION public.cantidad_en_palabras(p_cantidad numeric, p_presentacion text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, extensions AS $f$
  SELECT concat_ws(' ',
           rtrim(to_char(p_cantidad, 'FM999,999,990.9999'), '.'),
           CASE WHEN p_cantidad = 1 THEN regexp_replace(t, '^blister', 'blíster')
                WHEN t ~ '^blister' THEN regexp_replace(t, '^blister', 'blísteres')
                ELSE public.plural_de_presentacion(t, 2) END)
    FROM (SELECT nullif(regexp_replace(regexp_replace(regexp_replace(
                   lower(btrim(coalesce(p_presentacion, ''))),
                   '^(fco|frsco)\M', 'frasco'), '^gotas$', 'frasco de gotas'), ' x([0-9])', ' x \1'), '') AS t) x;
$f$;
REVOKE EXECUTE ON FUNCTION public.cantidad_en_palabras(numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cantidad_en_palabras(numeric, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.avisar_traslados_sin_aprobar_2h()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c_tz      constant text := 'America/El_Salvador';
  v_local   timestamp := now() AT TIME ZONE c_tz;
  v_t       record;
  v_lado    text;
  v_suc     integer;
  v_clave   text;
  v_vencido boolean;
  v_dest    uuid[];
  v_n       integer;
  v_titulo  text;
  v_cuerpo  text;
  v_datos   jsonb;
  v_total   integer := 0;
BEGIN
  IF v_local::time < time '07:00' OR v_local::time >= time '22:00' THEN
    RETURN 0;
  END IF;

  FOR v_t IN
    WITH pend AS (
      SELECT ar.id, ar.created_at, ar.employee_id, ar.note, ar.metadata,
             ar.type = 'INVENTORY_TRANSFER_PUSH' AS envio,
             nullif(ar.metadata->>'origen_branch_id', '')::integer AS sale,
             nullif(ar.metadata->>'branch_id', '')::integer        AS llega
        FROM public.approval_requests ar
       WHERE ar.type IN ('INVENTORY_TRANSFER_REQUEST', 'INVENTORY_TRANSFER_PUSH')
         AND ar.status = 'PENDING'
         AND ar.created_at <= now() - interval '2 hours'
         -- lo de más de 7 días ya no es una espera, es otra conversación
         AND ar.created_at >= now() - interval '7 days'
         -- un sobrante tiene su propio circuito de confirmación
         AND NOT (ar.metadata ? 'sobrante_de')
    )
    SELECT p.*, bs.name AS de, bl.name AS a,
           -- la que tiene que responder, y la que espera
           CASE WHEN p.envio THEN p.llega ELSE p.sale  END AS actua,
           CASE WHEN p.envio THEN p.sale  ELSE p.llega END AS otra,
           CASE WHEN p.envio THEN bl.name ELSE bs.name END AS falta,
           e.name AS quien,
           public.nombre_corto_de_empleado(e.first_names, e.last_names, e.name) AS quien_corto,
           EXISTS (SELECT 1 FROM public.avisos_emitidos x WHERE x.clave = 'TRASLADO_2H:' || p.id::text) AS ya_avisado
      FROM pend p
      JOIN public.branches bs ON bs.id = p.sale
      JOIN public.branches bl ON bl.id = p.llega
      LEFT JOIN public.employees e ON e.id = p.employee_id
     WHERE (SELECT count(*) FROM public.avisos_emitidos x
             WHERE x.clave IN ('TRASLADO_2H:' || p.id::text, 'TRASLADO_2H:' || p.id::text || ':otra')) < 2
     ORDER BY p.created_at
  LOOP
    -- Las 2 horas se cuentan con la sucursal que responde abierta: el reloj
    -- corre desde la apertura de hoy si se pidió antes.
    v_vencido := v_t.ya_avisado
      OR (public.sala_abierta_ahora(v_t.actua)
          AND now() - greatest(
                v_t.created_at,
                coalesce((v_local::date + (SELECT h.abre FROM public.horario_vigente_de_sala(v_t.actua::bigint, v_local::date) h))
                          AT TIME ZONE c_tz, v_t.created_at)
              ) >= interval '2 hours');
    CONTINUE WHEN v_vencido IS NOT TRUE;

    v_n := jsonb_array_length(coalesce(v_t.metadata->'items', '[]'::jsonb));
    v_datos := jsonb_strip_nulls(jsonb_build_object(
      'tipo',        CASE WHEN v_t.envio THEN 'envio' ELSE 'pedido' END,
      'de',          v_t.de,
      'a',           v_t.a,
      'falta',       v_t.falta,
      'quien',       v_t.quien,
      'quien_id',    v_t.employee_id,
      'quien_foto',  public.foto_de_empleado(v_t.employee_id),
      'motivo_tipo', nullif(btrim(v_t.metadata->>'motivo_tipo'), ''),
      'motivo',      left(public.motivo_de_solicitud(v_t.metadata, v_t.note), 200),
      'desde',       v_t.created_at,
      'productos',   (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                               'nombre', coalesce(nullif(i->>'descripcion', ''), 'Producto #' || (i->>'erp_product_id')),
                               'cuanto', CASE WHEN i->>'cantidad' ~ '^[0-9]+(\.[0-9]+)?$'
                                              THEN public.cantidad_en_palabras((i->>'cantidad')::numeric, i->>'presentacion_tipo') END)) ORDER BY ord)
                        FROM jsonb_array_elements(coalesce(v_t.metadata->'items', '[]'::jsonb)) WITH ORDINALITY AS x(i, ord)
                       WHERE ord <= 15),
      'mas',         nullif(greatest(v_n - 15, 0), 0)));

    -- El mismo texto les sirve a las dos, y se entiende sin abrir el aviso.
    v_titulo := v_t.falta || CASE WHEN v_t.envio THEN ' no ha aceptado un traslado' ELSE ' no ha aprobado un traslado' END;
    v_cuerpo := concat_ws(' ',
      CASE WHEN v_n > 0 THEN
        coalesce((v_datos->'productos'->0->>'cuanto') || ' de ', '')
          || coalesce(v_datos->'productos'->0->>'nombre', 'un producto')
          || CASE WHEN v_n = 1 THEN '.' WHEN v_n = 2 THEN ' y 1 producto más.' ELSE ' y ' || (v_n - 1) || ' productos más.' END END,
      'De', v_t.de, 'a', v_t.a || '.',
      CASE WHEN v_t.envio THEN 'Lo envía' ELSE 'Lo pide' END, coalesce(v_t.quien_corto, 'tu equipo') || '.',
      'Espera desde',
      CASE (v_t.created_at AT TIME ZONE c_tz)::date
        WHEN v_local::date     THEN 'las'
        WHEN v_local::date - 1 THEN 'ayer a las'
        ELSE 'el ' || to_char(v_t.created_at AT TIME ZONE c_tz, 'FMDD/FMMM') || ' a las' END,
      public.hora_12((v_t.created_at AT TIME ZONE c_tz)::time));

    FOREACH v_lado IN ARRAY ARRAY['actua', 'otra'] LOOP
      v_suc   := CASE v_lado WHEN 'actua' THEN v_t.actua ELSE v_t.otra END;
      v_clave := 'TRASLADO_2H:' || v_t.id::text || CASE v_lado WHEN 'otra' THEN ':otra' ELSE '' END;
      -- Cada sucursal lo recibe abierta. Cerrada, o sin nadie a quien avisarle,
      -- no se marca: se intenta en la próxima vuelta.
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.avisos_emitidos x WHERE x.clave = v_clave)
                 OR public.sala_abierta_ahora(v_suc) IS NOT TRUE;
      v_dest := public.destinatarios_de_traslado_en_espera(v_suc);
      CONTINUE WHEN v_dest IS NULL;

      v_total := v_total + coalesce(public.notify_employees(
        v_dest, 'TRASLADO_SIN_APROBAR', v_titulo, v_cuerpo, '/traslados',
        jsonb_build_object('request_ids', jsonb_build_array(v_t.id::text), 'branch_id', v_suc, 'espera', v_datos),
        true, v_suc), 0);

      INSERT INTO public.avisos_emitidos (clave, recipient_id)
      VALUES (v_clave, NULL::uuid)
      ON CONFLICT DO NOTHING;

      IF v_lado = 'actua' THEN
        UPDATE public.approval_requests ar
           SET metadata = ar.metadata || jsonb_build_object('escalon_aviso', 'JEFATURA_2H', 'aviso_2h_at', now())
         WHERE ar.id = v_t.id AND ar.status = 'PENDING';
      END IF;
    END LOOP;
  END LOOP;

  RETURN v_total;
END;
$function$;
