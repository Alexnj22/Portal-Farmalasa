SET lock_timeout = '5s';

-- El horario especial de una farmacia lo leen todos (2026-12-23). Mañana cierran
-- a las 7 y sólo el chat lo sabía: el cierre, los avisos y las alertas leían
-- `weekly_hours`. Ahora preguntan a `horario_de_sala` (especial > feriado >
-- semanal). Bodega y Administración quedan como estaban.
DO $g$
DECLARE c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('public.sala_abierta_ahora(integer)', '082db9ba4daafd264823c979c6b2aae2'),
    ('public.sala_hora_de_cierre(bigint,date)', 'd3ae4795a02a61cbeee7d9a95b755cec'),
    ('public.aviso_ventana(uuid,timestamp with time zone,text,text,bigint)', 'dacf92d5bdc26cbf1b18d2f1b02d769a'),
    ('public.inicio_alertas_operativas()', 'cba8d6590096b663c05f7b782c328fd7'),
    ('public.avisar_traslados_sin_aprobar_2h()', 'f06f24a0f73589c7980a88cb53aa7e68'),
    ('public.caja_cierre_automatico_decidir(integer,timestamp with time zone)', 'b901895e075a2ce32ea743a7eceb6fde')
  ) t(fn, m) LOOP
    IF md5(pg_get_functiondef(c.fn::regprocedure)) <> c.m THEN RAISE EXCEPTION '% cambió desde que se escribió esto', c.fn; END IF;
  END LOOP;
END $g$;


CREATE FUNCTION public.es_feriado_nacional(p_fecha date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT EXISTS (SELECT 1 FROM holidays h WHERE h.municipality IS NULL
    AND (h.holiday_date = p_fecha OR (h.is_recurring AND extract(month FROM h.holiday_date) = extract(month FROM p_fecha)
                                                     AND extract(day FROM h.holiday_date) = extract(day FROM p_fecha))));
$$;

-- El semanal a secas, como se leía hasta hoy.
CREATE FUNCTION public.horario_semanal_de_sala(p_branch bigint, p_fecha date) RETURNS TABLE (abre time, cierra time)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_dia jsonb;
BEGIN
  SELECT b.weekly_hours -> extract(dow FROM p_fecha)::int::text INTO v_dia FROM branches b WHERE b.id = p_branch;
  IF coalesce((v_dia->>'isOpen')::boolean, false) IS NOT TRUE THEN RETURN; END IF;
  abre := hora_del_horario(v_dia->>'start'); cierra := hora_del_horario(v_dia->>'end');
  -- Cierra antes de abrir = cruza la medianoche. No se adivina.
  IF abre IS NULL OR cierra IS NULL OR cierra <= abre THEN RETURN; END IF;
  RETURN NEXT;
END $$;

-- Lo que leen cierre, avisos y alertas: farmacias por `horario_de_sala`; el
-- resto, su semanal.
CREATE FUNCTION public.horario_vigente_de_sala(p_branch bigint, p_fecha date) RETURNS TABLE (abre time, cierra time)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM branches b WHERE b.id = p_branch AND b.type = 'FARMACIA') THEN
    RETURN QUERY SELECT h.abre, h.cierra FROM horario_de_sala(p_branch, p_fecha) h WHERE h.cierra > h.abre;
  ELSE
    RETURN QUERY SELECT h.abre, h.cierra FROM horario_semanal_de_sala(p_branch, p_fecha) h;
  END IF;
END $$;

-- Para la app de clientes: todas las farmacias, varios días, en una llamada.
CREATE FUNCTION public.horario_de_farmacias(p_desde date, p_dias integer DEFAULT 7) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  RETURN (SELECT coalesce(json_agg(json_build_object('branch_id', b.id, 'fecha', f.d::date, 'dia', extract(dow FROM f.d)::int,
            'abre', to_char(h.abre, 'HH24:MI'), 'cierra', to_char(h.cierra, 'HH24:MI')) ORDER BY b.id, f.d), '[]'::json)
    FROM branches b CROSS JOIN generate_series(p_desde::timestamp, p_desde::timestamp + (least(greatest(p_dias, 1), 14) - 1) * interval '1 day', interval '1 day') f(d)
    LEFT JOIN LATERAL horario_vigente_de_sala(b.id, f.d::date) h ON true
   WHERE b.type = 'FARMACIA');
END $$;


CREATE OR REPLACE FUNCTION public.sala_abierta_ahora(p_branch_id integer)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_hoy   jsonb;
    v_ini   time;
    v_fin   time;
    v_ahora time := (now() AT TIME ZONE 'America/El_Salvador')::time;
    v_dow   text := extract(dow from (now() AT TIME ZONE 'America/El_Salvador'))::integer::text;
BEGIN
    IF p_branch_id IS NULL THEN RETURN true; END IF;

    IF EXISTS (SELECT 1 FROM public.branches b WHERE b.id = p_branch_id AND b.type = 'FARMACIA') THEN
        SELECT h.abre, h.cierra INTO v_ini, v_fin
          FROM public.horario_de_sala(p_branch_id, (now() AT TIME ZONE 'America/El_Salvador')::date) h;
        IF FOUND THEN
            RETURN v_fin <= v_ini OR (v_ahora >= v_ini AND v_ahora < v_fin);
        END IF;
        IF EXISTS (SELECT 1 FROM public.sucursal_horario_especial s
                    WHERE s.branch_id = p_branch_id AND s.fecha = (now() AT TIME ZONE 'America/El_Salvador')::date AND s.cerrada) THEN
            RETURN false;
        END IF;
        -- Sin horas: abajo se distingue «cerrada» de «sin horario cargado».
        IF public.es_feriado_nacional((now() AT TIME ZONE 'America/El_Salvador')::date) THEN v_dow := '0'; END IF;
    END IF;

    SELECT b.weekly_hours -> v_dow INTO v_hoy
      FROM public.branches b WHERE b.id = p_branch_id;

    IF v_hoy IS NULL OR jsonb_typeof(v_hoy) <> 'object' THEN RETURN true; END IF;
    IF coalesce((v_hoy->>'isOpen')::boolean, true) = false THEN RETURN false; END IF;

    v_ini := public.hora_del_horario(v_hoy->>'start');
    v_fin := public.hora_del_horario(v_hoy->>'end');
    IF v_ini IS NULL OR v_fin IS NULL OR v_fin <= v_ini THEN RETURN true; END IF;

    RETURN v_ahora >= v_ini AND v_ahora < v_fin;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sala_hora_de_cierre(p_branch bigint, p_dia date)
 RETURNS time without time zone
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
    -- Sin horario ese día, cerrada o cruzando la medianoche: NULL.
    RETURN (SELECT h.cierra FROM public.horario_vigente_de_sala(p_branch, p_dia) h);
END $function$;

CREATE OR REPLACE FUNCTION public.aviso_ventana(p_employee uuid, p_ts timestamp with time zone DEFAULT now(), p_tipo text DEFAULT NULL::text, p_subtipo text DEFAULT NULL::text, p_sucursal bigint DEFAULT NULL::bigint)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c_tz     constant text := 'America/El_Salvador';
  v_local  timestamp := p_ts AT TIME ZONE c_tz;
  v_sala   bigint;
  v_admin  boolean;
  v_clase  text;
  v_suc    bigint;
  v_dia    date;
  v_abre   time;
  v_cierra time;
BEGIN
  SELECT e.branch_id INTO v_sala FROM public.employees e WHERE e.id = p_employee;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.avisos_sin_horario s WHERE s.employee_id = p_employee) THEN
    RETURN NULL;
  END IF;
  v_admin := public.aviso_es_de_administracion(p_employee);
  IF v_admin AND p_tipo IS NOT NULL THEN
    -- Gana la clase del subtipo; sin fila, se trata como urgente.
    SELECT c.clase INTO v_clase FROM public.avisos_clase c
     WHERE c.tipo = p_tipo AND c.subtipo IN ('', coalesce(p_subtipo, ''))
     ORDER BY (c.subtipo <> '') DESC LIMIT 1;
    -- Una sucursal sin horario cargado cuenta como aviso sin sucursal.
    IF v_clase = 'cliente' AND p_sucursal IS NOT NULL
       AND EXISTS (SELECT 1 FROM generate_series(0, 6) g
                    WHERE public.sala_hora_de_cierre(p_sucursal, v_local::date + g) IS NOT NULL) THEN
      v_suc := p_sucursal;
    END IF;
  END IF;

  FOR d IN 0..14 LOOP
    v_dia := v_local::date + d;
    IF v_clase = 'cliente' THEN
      -- La de la sucursal del aviso; sin ella, de la primera que abre a la última
      -- que cierra, sólo farmacias. La que no abre ese día no tiene cierre.
      SELECT min(h.abre), max(h.cierra)
        INTO v_abre, v_cierra
        FROM public.branches b
        CROSS JOIN LATERAL public.horario_vigente_de_sala(b.id, v_dia) h
       WHERE CASE WHEN v_suc IS NULL THEN b.type = 'FARMACIA' ELSE b.id = v_suc END;
    ELSIF v_admin AND v_clase = 'normal' THEN
      v_abre := time '08:00';
      v_cierra := time '18:00';
    ELSIF v_admin THEN
      v_abre := time '07:00';
      v_cierra := time '23:00';
    ELSE
      v_abre := time '07:00';
      v_cierra := CASE WHEN v_sala IS NULL THEN time '17:00'
                       ELSE public.sala_hora_de_cierre(v_sala, v_dia) END;
    END IF;
    CONTINUE WHEN v_cierra IS NULL OR v_cierra <= v_abre;
    IF v_local < v_dia + v_abre THEN
      RETURN (v_dia + v_abre) AT TIME ZONE c_tz;
    END IF;
    IF v_local < v_dia + v_cierra THEN
      RETURN NULL;
    END IF;
  END LOOP;
  -- Dos semanas sin ventana es un dato roto, no un horario: entregar antes
  -- que retener un aviso para siempre.
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.inicio_alertas_operativas()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_t     timestamp := (now() AT TIME ZONE 'America/El_Salvador');
    v_hoy   date := v_t::date;
    v_hora  time := v_t::time;
    v_todas boolean;
    v_sala  bigint;
BEGIN
    IF NOT (SELECT public.auth_has_module_permission('dash_branches', 'can_view')) THEN
        RETURN '[]'::json;
    END IF;
    v_todas := (SELECT public.auth_module_scope('dash_branches')) = 'ALL';
    v_sala  := (SELECT public.auth_employee_branch_id());
    IF NOT v_todas AND v_sala IS NULL THEN RETURN '[]'::json; END IF;

    RETURN (
      SELECT coalesce(json_agg(to_json(x) ORDER BY x.branch_id), '[]'::json)
      FROM (
        SELECT b.id AS branch_id,
               (SELECT count(*) FROM public.cortes_caja c
                 WHERE c.branch_id = b.id AND c.estado = 'PENDIENTE' AND c.tipo <> 'Z'
                   AND c.fecha >= v_hoy - 7
                   AND c.capturado_at < now() - interval '30 minutes')::int AS cortes_sin_confirmar,
               (SELECT min(a.abierta_el) FROM public.cortes_caja_aperturas a
                 WHERE a.branch_id = b.id AND a.cerrada_at IS NULL
                   AND a.abierta_el < v_hoy) AS caja_sin_cerrar_desde,
               CASE WHEN hs.abre IS NOT NULL
                         AND v_hora >= hs.abre + interval '2 hours'
                         AND v_hora <  hs.cierra
                         -- Sólo salas que venden: Bodega y Administración no.
                         AND EXISTS (SELECT 1 FROM public.sales_invoices s0
                                      WHERE s0.branch_id = b.id AND s0.fecha >= v_hoy - 7)
                         AND NOT EXISTS (SELECT 1 FROM public.sales_invoices s
                                          WHERE s.branch_id = b.id AND s.fecha = v_hoy
                                            AND public.venta_valida(s.estado)
                                            AND s.hora >= v_hora - interval '2 hours')
                    THEN (SELECT max(s.hora) FROM public.sales_invoices s
                           WHERE s.branch_id = b.id AND s.fecha = v_hoy
                             AND public.venta_valida(s.estado))
               END AS sin_ventas_desde,
               (hs.abre IS NOT NULL
                 AND v_hora >= hs.abre + interval '2 hours'
                 AND v_hora <  hs.cierra
                 AND EXISTS (SELECT 1 FROM public.sales_invoices s0
                              WHERE s0.branch_id = b.id AND s0.fecha >= v_hoy - 7)
                 AND NOT EXISTS (SELECT 1 FROM public.sales_invoices s
                                  WHERE s.branch_id = b.id AND s.fecha = v_hoy
                                    AND public.venta_valida(s.estado)
                                    AND s.hora >= v_hora - interval '2 hours')) AS sin_ventas
        FROM public.branches b
        LEFT JOIN LATERAL public.horario_vigente_de_sala(b.id, v_hoy) hs ON true
        WHERE (v_todas OR b.id = v_sala)
      ) x
      WHERE x.cortes_sin_confirmar > 0 OR x.caja_sin_cerrar_desde IS NOT NULL OR x.sin_ventas
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.avisar_traslados_sin_aprobar_2h()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c_tz     constant text := 'America/El_Salvador';
  v_local  timestamp := now() AT TIME ZONE c_tz;
  v_s      record;
  v_dest   uuid[];
  v_n      integer;
  v_total  integer := 0;
  v_titulo text;
  v_cuerpo text;
BEGIN
  IF v_local::time < time '07:00' OR v_local::time >= time '22:00' THEN
    RETURN 0;
  END IF;

  FOR v_s IN
    WITH pend AS (
      SELECT ar.id, ar.type, ar.created_at,
             CASE WHEN ar.type = 'INVENTORY_TRANSFER_PUSH'
                  THEN nullif(ar.metadata->>'branch_id', '')::integer
                  ELSE nullif(ar.metadata->>'origen_branch_id', '')::integer END AS actua,
             CASE WHEN ar.type = 'INVENTORY_TRANSFER_PUSH'
                  THEN coalesce(nullif(ar.metadata->>'origen_branch_name', ''), 'otra sucursal')
                  ELSE coalesce(nullif(ar.metadata->>'branch_name', ''), 'otra sucursal') END AS otra
        FROM public.approval_requests ar
       WHERE ar.type IN ('INVENTORY_TRANSFER_REQUEST', 'INVENTORY_TRANSFER_PUSH')
         AND ar.status = 'PENDING'
         AND ar.created_at <= now() - interval '2 hours'
         -- lo de más de 7 días ya no es una espera, es otra conversación
         AND ar.created_at >= now() - interval '7 days'
         -- un sobrante tiene su propio circuito de confirmación
         AND NOT (ar.metadata ? 'sobrante_de')
         AND NOT EXISTS (SELECT 1 FROM public.avisos_emitidos a
                          WHERE a.clave = 'TRASLADO_2H:' || ar.id::text)
    ), listos AS (
      SELECT p.*, b.name AS sucursal
        FROM pend p
        JOIN public.branches b ON b.id = p.actua
       WHERE public.sala_abierta_ahora(p.actua)
         -- el reloj corre desde la apertura de hoy si se pidió antes
         AND now() - greatest(
               p.created_at,
               coalesce((v_local::date + (SELECT h.abre FROM public.horario_vigente_de_sala(b.id, v_local::date) h))
                         AT TIME ZONE c_tz, p.created_at)
             ) >= interval '2 hours'
    )
    SELECT actua, sucursal,
           count(*)                                AS cuantos,
           count(*) FILTER (WHERE type = 'INVENTORY_TRANSFER_PUSH') AS envios,
           min(otra)                               AS una_otra,
           count(DISTINCT otra)                    AS n_otras,
           to_jsonb(array_agg(id ORDER BY created_at)::text[]) AS ids,
           min(created_at)                         AS desde
      FROM listos
     GROUP BY actua, sucursal
  LOOP
    SELECT array_agg(e.id) INTO v_dest
      FROM public.employees e
      JOIN public.roles r ON r.id = coalesce(public.cargo_de_apoyo_vigente(e.id), e.role_id)
     WHERE e.status = 'ACTIVO'
       AND coalesce(public.sala_de_apoyo_vigente(e.id)::bigint, e.branch_id::bigint) = v_s.actua
       AND r.name IN ('Jefe/a de Sala', 'Subjefe/a de Sala');

    IF coalesce(array_length(v_dest, 1), 0) = 0 THEN
      SELECT array_agg(e.id) INTO v_dest
        FROM public.employees e JOIN public.roles r ON r.id = e.role_id
       WHERE e.status = 'ACTIVO' AND r.name = 'Supervisor/a de Ventas';
    END IF;
    CONTINUE WHEN coalesce(array_length(v_dest, 1), 0) = 0;

    v_titulo := v_s.sucursal || ': '
             || CASE WHEN v_s.cuantos = 1 THEN 'un traslado lleva más de 2 horas sin aprobar'
                     ELSE v_s.cuantos || ' traslados llevan más de 2 horas sin aprobar' END;
    v_cuerpo := CASE WHEN v_s.n_otras = 1 THEN v_s.una_otra || ' espera'
                     ELSE v_s.una_otra || ' y ' || (v_s.n_otras - 1)
                          || CASE WHEN v_s.n_otras = 2 THEN ' sucursal más esperan' ELSE ' sucursales más esperan' END END
             || CASE WHEN v_s.envios = v_s.cuantos
                     THEN CASE WHEN v_s.cuantos = 1 THEN ' que acepten su envío.' ELSE ' que acepten sus envíos.' END
                     ELSE CASE WHEN v_s.cuantos = 1 THEN ' que aprueben su traslado.' ELSE ' que aprueben sus traslados.' END END
             || ' Revísalo en Traslados.';

    v_n := public.notify_employees(
             v_dest, 'TRASLADO_SIN_APROBAR', v_titulo, v_cuerpo, '/traslados',
             jsonb_build_object('request_ids', v_s.ids,
                                'branch_id',   v_s.actua,
                                'sucursal',    v_s.sucursal,
                                'desde',       v_s.desde),
             true, v_s.actua);

    INSERT INTO public.avisos_emitidos (clave, recipient_id)
    SELECT 'TRASLADO_2H:' || t, NULL::uuid
      FROM jsonb_array_elements_text(v_s.ids) t
    ON CONFLICT DO NOTHING;

    UPDATE public.approval_requests ar
       SET metadata = ar.metadata || jsonb_build_object('escalon_aviso', 'JEFATURA_2H',
                                                        'aviso_2h_at',   now())
     WHERE ar.id::text IN (SELECT jsonb_array_elements_text(v_s.ids))
       AND ar.status = 'PENDING';

    v_total := v_total + coalesce(v_n, array_length(v_dest, 1));
  END LOOP;

  RETURN v_total;
END;
$function$;

CREATE OR REPLACE FUNCTION public.caja_cierre_automatico_decidir(p_branch_id integer, p_momento timestamp with time zone DEFAULT now())
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  -- La regla del usuario, en dos números.
  c_espera constant interval := interval '1 hour';  -- después de la hora de cierre
  c_cerca  constant interval := interval '1 hour';  -- «un corte cerca del cierre»
  v_local  timestamp := p_momento AT TIME ZONE 'America/El_Salvador';
  v_dia    date      := (p_momento AT TIME ZONE 'America/El_Salvador')::date;
  v_cierra time;
  v_semanal time;
  v_c      record;
  v_falta  json;
  v_pend   numeric;
  v_base   jsonb;
BEGIN
  -- Con el horario del día se busca el corte del cierre; la hora de espera
  -- corre desde el más tarde de los dos: un día corto no adelanta este cierre,
  -- que no se deshace. Marcada cerrada pero con caja abierta: su semanal.
  SELECT h.cierra INTO v_semanal FROM public.horario_semanal_de_sala(p_branch_id, v_dia) h;
  v_cierra := coalesce(public.sala_hora_de_cierre(p_branch_id, v_dia), v_semanal);
  v_base := jsonb_build_object('branch_id', p_branch_id, 'fecha', v_dia,
                               'cierre', to_char(v_cierra, 'HH24:MI'));

  IF v_cierra IS NULL THEN
    RETURN (v_base || jsonb_build_object('procede', false, 'motivo', 'sin_horario'))::json;
  END IF;

  IF v_local < v_dia + greatest(v_cierra, v_semanal) + c_espera THEN
    RETURN (v_base || jsonb_build_object('procede', false, 'motivo', 'todavia_no'))::json;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.cortes_caja_aperturas a
                  WHERE a.branch_id = p_branch_id AND a.abierta_el = v_dia
                    AND a.cerrada_at IS NULL) THEN
    RETURN (v_base || jsonb_build_object('procede', false, 'motivo', 'sin_caja_abierta'))::json;
  END IF;

  IF EXISTS (SELECT 1 FROM public.cortes_caja c
              WHERE c.branch_id = p_branch_id AND c.fecha = v_dia AND c.tipo = 'Z') THEN
    RETURN (v_base || jsonb_build_object('procede', false, 'motivo', 'ya_tiene_z'))::json;
  END IF;

  -- El corte cercano al cierre: el último C del día que no se haya descartado,
  -- desde una hora antes del cierre en adelante. Confirmado o pendiente: el de
  -- las 21:00 que hace el sistema solo nace pendiente y nadie lo va a firmar.
  SELECT c.id, c.hora, c.estado INTO v_c
    FROM public.cortes_caja c
   WHERE c.branch_id = p_branch_id AND c.fecha = v_dia
     AND c.tipo = 'C' AND c.estado <> 'DESCARTADO'
     AND c.hora >= v_cierra - c_cerca
   ORDER BY c.hora DESC, c.id DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN (v_base || jsonb_build_object('procede', false, 'motivo', 'sin_corte_al_cierre'))::json;
  END IF;

  v_base := v_base || jsonb_build_object('corte_id', v_c.id,
                                         'corte_hora', to_char(v_c.hora, 'HH24:MI'),
                                         'corte_estado', v_c.estado);

  v_falta := public.caja_falta_contra_corte(p_branch_id, v_dia, v_c.id);
  IF (v_falta->>'medido')::boolean IS NOT TRUE THEN
    RETURN (v_base || jsonb_build_object('procede', false, 'motivo', 'no_se_pudo_medir'))::json;
  END IF;

  v_pend := (v_falta->>'falta')::numeric;
  IF v_pend >= 0.01 THEN
    RETURN (v_base || jsonb_build_object('procede', false, 'motivo', 'efectivo_sin_contar',
                                         'falta', v_pend))::json;
  END IF;

  RETURN (v_base || jsonb_build_object('procede', true, 'motivo', NULL, 'falta', v_pend))::json;
END $function$;


REVOKE EXECUTE ON FUNCTION public.es_feriado_nacional(date), public.horario_semanal_de_sala(bigint, date),
  public.horario_vigente_de_sala(bigint, date), public.horario_de_farmacias(date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.es_feriado_nacional(date), public.horario_semanal_de_sala(bigint, date),
  public.horario_vigente_de_sala(bigint, date), public.horario_de_farmacias(date, integer) TO service_role;
NOTIFY pgrst, 'reload schema';
