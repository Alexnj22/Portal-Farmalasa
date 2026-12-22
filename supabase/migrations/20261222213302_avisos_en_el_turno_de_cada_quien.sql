-- A cada empleado de sucursal el teléfono le suena sólo durante su turno
-- (2026-12-22, decisión del usuario). Va después del horario de administración,
-- que no cambia. El turno va de la hora de entrada a la de salida: la pausa no lo
-- corta. El chat de clientes suena a quien está de turno. Suenan como antes los
-- comunicados y lo dirigido a la persona.
-- La campana muestra todo al momento: sólo espera el sonido.
SET lock_timeout = '5s';

ALTER TABLE public.avisos_clase
  ADD COLUMN en_sucursal text NOT NULL DEFAULT 'turno' CHECK (en_sucursal IN ('turno', 'persona')),
  ADD COLUMN vence_en_el_dia boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.avisos_clase.en_sucursal IS
  'Personal de sucursal: turno = suena en su turno; persona = va dirigido a ella y suena en el horario de la sucursal. Un tipo sin fila espera al turno.';
COMMENT ON COLUMN public.avisos_clase.vence_en_el_dia IS
  'Al día siguiente ya no sirve: no suena, queda en la campana.';

INSERT INTO public.avisos_clase (tipo, subtipo, clase, motivo) VALUES
  ('IMPRESION_VENCIDA', '', 'por_decidir', 'su ticket no se imprimió'),
  ('REQUEST_DECIDED', 'INVENTORY_TRANSFER_PUSH', 'por_decidir', 'va a la sucursal, no a quien pidió');
UPDATE public.avisos_clase SET en_sucursal = 'persona'
 WHERE (tipo, subtipo) IN (('REQUEST_DECIDED', ''), ('REQUEST_DECIDED', 'CAJA_INGRESO_AUTORIZACION'),
   ('REQUEST_RESOLVED', 'INVENTORY_LOAD_REQUEST'), ('REQUEST_RESOLVED', 'INVENTORY_DISCARD_REQUEST'),
   ('MINMAX_DECIDED', ''), ('PRODUCTO_ERROR_RESPUESTA', ''), ('RECETA_SOLICITADA_RESPUESTA', ''),
   ('IMPRESION_VENCIDA', ''), ('DOCUMENT_EXPIRY', ''), ('MARKETING', ''), ('APP_PERSONAL_LISTA', ''));
UPDATE public.avisos_clase SET vence_en_el_dia = true
 WHERE tipo IN ('PEDIDO_LLEGADA', 'PEDIDO_TRACKING', 'BITACORA_POR_VENCER', 'CORTE_NUEVO');

-- El turno de una persona en un día. NULL = sin horario cargado. Las mismas
-- fuentes que `empleados_en_turno`; las ausencias, las de `kiosco_impedimento`.
CREATE FUNCTION public.aviso_turno_de(p_employee uuid, p_dia date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_dow    int := extract(dow FROM p_dia)::int;
  v_semana date := date_trunc('week', p_dia::timestamp)::date;
  v_dia    jsonb;
  v_turno  text;
BEGIN
  IF public.esta_suspendido(p_employee, p_dia) OR EXISTS (
       SELECT 1 FROM public.employee_events ev
        WHERE ev.employee_id = p_employee
          AND ev.type IN ('VACATION', 'DISABILITY', 'PERMIT')
          AND ev.date <= p_dia
          AND coalesce(ev.metadata->>'endDate', ev.date::text) >= p_dia::text
          AND NOT EXISTS (SELECT 1 FROM public.employee_events r
                           WHERE r.employee_id = p_employee
                             AND r.type = 'VACATION_RECALL' AND r.date = p_dia)) THEN
    RETURN jsonb_build_object('trabaja', false, 'ausente', true);
  END IF;
  SELECT c.schedule_data INTO v_dia FROM public.schedule_coverage c
   WHERE c.employee_id = p_employee AND c.week_start_date = v_semana AND c.day_of_week = v_dow LIMIT 1;
  IF v_dia IS NULL THEN
    SELECT r.schedule_data -> v_dow::text INTO v_dia FROM public.employee_rosters r
     WHERE r.employee_id = p_employee AND r.week_start_date = v_semana AND r.status = 'PUBLISHED' LIMIT 1;
  END IF;
  IF v_dia IS NULL THEN RETURN NULL; END IF;
  v_turno := nullif(coalesce(v_dia->>'shiftId', v_dia->>'shift_id'), '');
  RETURN public.turno_del_dia(v_dia,
    CASE WHEN v_turno IS NOT NULL THEN (SELECT to_jsonb(s) FROM public.shifts s WHERE s.id::text = v_turno) END);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.aviso_turno_de(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_turno_de(uuid, date) TO service_role;

-- NULL = está en su turno; si no, cuándo empieza el próximo.
CREATE FUNCTION public.aviso_ventana_turno(p_employee uuid, p_ts timestamptz DEFAULT now())
 RETURNS timestamptz
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c_tz    constant text := 'America/El_Salvador';
  v_local timestamp := p_ts AT TIME ZONE c_tz;
  v_sala  bigint;
  v_dia   date;
  v_t     jsonb;
  v_ini   timestamp;
  v_fin   timestamp;
  v_fuera boolean := false;
BEGIN
  SELECT e.branch_id INTO v_sala FROM public.employees e WHERE e.id = p_employee;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.avisos_sin_horario s WHERE s.employee_id = p_employee) THEN
    RETURN NULL;
  END IF;

  -- Desde ayer: un turno puede cruzar la medianoche.
  FOR d IN -1..14 LOOP
    v_dia := v_local::date + d;
    v_t := public.aviso_turno_de(p_employee, v_dia);
    IF v_t IS NULL THEN
      -- Sin horario cargado ese día: el de la sucursal.
      v_ini := v_dia + time '07:00';
      v_fin := v_dia + CASE WHEN v_sala IS NULL THEN time '17:00'
                            ELSE public.sala_hora_de_cierre(v_sala, v_dia) END;
    ELSIF NOT coalesce((v_t->>'trabaja')::boolean, false) THEN
      v_fuera := v_fuera OR v_t ? 'ausente';
      CONTINUE;
    ELSE
      v_ini := v_dia + (v_t->>'inicio')::time;
      v_fin := v_dia + (v_t->>'fin')::time
               + CASE WHEN (v_t->>'cruza')::boolean THEN interval '1 day' ELSE interval '0' END;
    END IF;
    CONTINUE WHEN v_fin IS NULL OR v_fin <= v_ini OR v_local >= v_fin;
    IF v_local < v_ini THEN RETURN v_ini AT TIME ZONE c_tz; END IF;
    RETURN NULL;
  END LOOP;
  -- Vacaciones o incapacidad largas: se vuelve a mirar en dos semanas.
  IF v_fuera THEN RETURN (v_local::date + 14 + time '07:00') AT TIME ZONE c_tz; END IF;
  -- Dos semanas sin turno y sin ausencia es un dato roto: entregar antes que retener.
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.aviso_ventana_turno(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_ventana_turno(uuid, timestamptz) TO service_role;

-- La campana ya no espera: el sonido lo decide `avisos_filtrar_push`. El
-- disparador se queda (quitarlo pide bloquear `notifications`), sin efecto.
CREATE OR REPLACE FUNCTION public.avisos_horario_notificacion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.avisos_filtrar_push(p_ids uuid[], p_payload jsonb)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_id         uuid;
  v_abre       timestamptz;
  v_ok         uuid[] := '{}';
  v_push       jsonb := coalesce(p_payload, '{}'::jsonb) - 'target_type' - 'target_value';
  v_comunicado boolean := v_push ? 'announcement_id';
  v_tipo       text := v_push->>'tipo';
  v_sub        text := v_push->>'subtipo';
  v_suc        bigint := (v_push->>'sucursal')::bigint;
  v_persona    boolean := false;
  v_alguien    boolean := false;   -- ¿le suena a alguien de turno?
  v_esperan    uuid[] := '{}';
  v_cuando     timestamptz[] := '{}';
  v_nadie      boolean;
  v_varios     boolean;            -- ¿iba a varias personas de sucursal?
BEGIN
  -- Muchas funciones mandan el envío sin decir el tipo. La fila de la campana se
  -- escribió en la misma operación, con el mismo título: de ahí sale.
  IF v_tipo IS NULL AND NOT v_comunicado THEN
    SELECT n.type, n.metadata->>'request_type', n.branch_id INTO v_tipo, v_sub, v_suc
      FROM public.notifications n
     WHERE n.recipient_id = ANY(p_ids) AND n.title = v_push->>'title'
       AND n.created_at > now() - interval '15 minutes'
     ORDER BY n.created_at DESC LIMIT 1;
    v_push := v_push || jsonb_strip_nulls(jsonb_build_object('tipo', v_tipo, 'subtipo', v_sub, 'sucursal', v_suc));
  END IF;
  -- Cuándo nació: el aviso puede esperar más de una vez.
  IF NOT v_push ? 'nacio_el' THEN v_push := v_push || jsonb_build_object('nacio_el', now()); END IF;

  SELECT c.en_sucursal = 'persona' INTO v_persona FROM public.avisos_clase c
   WHERE c.tipo = v_tipo AND c.subtipo IN ('', coalesce(v_sub, ''))
   ORDER BY (c.subtipo <> '') DESC LIMIT 1;
  v_persona := v_comunicado OR coalesce(v_persona, false);

  FOREACH v_id IN ARRAY coalesce(p_ids, '{}') LOOP
    IF v_persona OR public.aviso_es_de_administracion(v_id) THEN
      v_abre := public.aviso_ventana(v_id, now(), v_tipo, v_sub, v_suc);
      IF v_abre IS NULL THEN
        v_ok := v_ok || v_id;
      ELSE
        INSERT INTO public.avisos_diferidos (employee_id, entregar_en, push) VALUES (v_id, v_abre, v_push);
      END IF;
    ELSE
      v_abre := public.aviso_ventana_turno(v_id, now());
      IF v_abre IS NULL THEN
        v_ok := v_ok || v_id;
        v_alguien := true;
      ELSE
        v_esperan := v_esperan || v_id;
        v_cuando := v_cuando || v_abre;
      END IF;
    END IF;
  END LOOP;

  -- El aviso iba a varias personas y ninguna con teléfono está de turno: suena
  -- como antes si la sucursal está abierta, salvo a quien está de vacaciones,
  -- incapacitado, con permiso o suspendido. El que va a una sola persona por su
  -- cargo espera a su turno, aunque también vaya a administración, que no cuenta. `p_ids` trae sólo a quien tiene teléfono; a cuántas
  -- iba lo dice el envío. Una entrega de la cola va a una parte de la gente, así
  -- que no puede decir que no había nadie.
  v_varios := CASE WHEN p_payload->>'target_type' = 'EMPLOYEE' AND jsonb_typeof(p_payload->'target_value') = 'array'
                   THEN (SELECT count(*) > 1 FROM public.employees e
                          WHERE e.id::text IN (SELECT jsonb_array_elements_text(p_payload->'target_value'))
                            AND NOT public.aviso_es_de_administracion(e.id))
                   WHEN p_payload->>'target_type' = 'EMPLOYEE' THEN false
                   WHEN p_payload->>'target_type' IS NOT NULL THEN true
                   ELSE (SELECT count(DISTINCT x) > 1 FROM unnest(p_ids) x
                          WHERE NOT public.aviso_es_de_administracion(x)) END;
  v_nadie := v_varios AND NOT v_alguien AND NOT v_push ? 'reentrega';
  FOR i IN 1..cardinality(v_esperan) LOOP
    IF v_nadie AND public.aviso_ventana(v_esperan[i], now()) IS NULL
       AND NOT coalesce(public.aviso_turno_de(v_esperan[i], (now() AT TIME ZONE 'America/El_Salvador')::date) ? 'ausente', false) THEN
      v_ok := v_ok || v_esperan[i];
    ELSE
      INSERT INTO public.avisos_diferidos (employee_id, entregar_en, push)
      VALUES (v_esperan[i], v_cuando[i], v_push);
    END IF;
  END LOOP;
  RETURN v_ok;
END;
$function$;

CREATE OR REPLACE FUNCTION public.avisos_entregar_diferidos()
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_con_push uuid[];
  v_campana  integer;
  v_push     integer := 0;
  g          record;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _avisos_entrega (LIKE public.avisos_diferidos) ON COMMIT DROP;
  TRUNCATE _avisos_entrega;

  WITH due AS (
    UPDATE public.avisos_diferidos SET entregado_at = now()
     WHERE entregado_at IS NULL AND entregar_en <= now()
    RETURNING *
  )
  INSERT INTO _avisos_entrega SELECT * FROM due;

  -- La campana: la fila tal como nació, con la hora de entrega (así queda
  -- arriba y el aviso en tiempo real salta) y la de origen en `metadata`.
  PERFORM set_config('avisos.entregando', 'on', true);
  INSERT INTO public.notifications
  SELECT (jsonb_populate_record(NULL::public.notifications,
            d.notificacion || jsonb_build_object(
              'created_at', now(),
              'metadata', coalesce(d.notificacion->'metadata', '{}'::jsonb)
                          || jsonb_build_object('nacio_el', d.notificacion->>'created_at')))).*
    FROM _avisos_entrega d
   WHERE d.notificacion IS NOT NULL
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_campana = ROW_COUNT;
  PERFORM set_config('avisos.entregando', '', true);

  SELECT array_agg((notificacion->>'id')::uuid) INTO v_con_push
    FROM _avisos_entrega WHERE notificacion IS NOT NULL AND con_push;
  IF v_con_push IS NOT NULL THEN
    v_push := v_push + public.push_de_notificaciones(v_con_push);
  END IF;

  -- Los envíos que esperaban. No suena lo que ya se leyó o se borró en la
  -- campana, ni lo que sólo servía el día en que nació.
  CREATE TEMP TABLE IF NOT EXISTS _avisos_suenan (employee_id uuid, push jsonb, junta boolean) ON COMMIT DROP;
  TRUNCATE _avisos_suenan;
  INSERT INTO _avisos_suenan
  SELECT d.employee_id, d.push || jsonb_build_object('reentrega', true),
         -- Se juntan sólo los del turno: ni administración, ni comunicados, ni lo personal.
         NOT a.admin AND NOT d.push ? 'announcement_id' AND coalesce(c.en_sucursal, 'turno') = 'turno'
    FROM _avisos_entrega d
    CROSS JOIN LATERAL (SELECT public.aviso_es_de_administracion(d.employee_id) AS admin,
                               coalesce((d.push->>'nacio_el')::timestamptz, d.created_at) AS nacio) a
    LEFT JOIN LATERAL (SELECT k.en_sucursal, k.vence_en_el_dia FROM public.avisos_clase k
                        WHERE k.tipo = d.push->>'tipo' AND k.subtipo IN ('', coalesce(d.push->>'subtipo', ''))
                        ORDER BY (k.subtipo <> '') DESC LIMIT 1) c ON true
   WHERE d.push IS NOT NULL
     AND (a.admin OR NOT coalesce(c.vence_en_el_dia, false)
          OR (a.nacio AT TIME ZONE 'America/El_Salvador')::date = (now() AT TIME ZONE 'America/El_Salvador')::date)
     -- Con otro del mismo título todavía sin leer, sí suena.
     AND NOT (SELECT coalesce(bool_and(n.read_at IS NOT NULL OR n.deleted_at IS NOT NULL), false)
                FROM public.notifications n
               WHERE n.recipient_id = d.employee_id AND n.title = d.push->>'title'
                 AND n.created_at BETWEEN a.nacio - interval '15 minutes' AND a.nacio);

  -- Uno por contenido, a todos los que lo esperaban; a quien se le juntaron
  -- varios de su turno, uno solo con la cuenta.
  FOR g IN
    WITH n AS (SELECT s.*, CASE WHEN s.junta THEN count(*) OVER (PARTITION BY s.employee_id, s.junta) ELSE 1 END AS cuantos
                 FROM _avisos_suenan s),
         e AS (SELECT DISTINCT n.employee_id,
                      CASE WHEN n.cuantos = 1 THEN n.push
                           ELSE jsonb_build_object('title', format('Tienes %s avisos sin leer', n.cuantos),
                                                   'message', 'Revísalos en la campana.', 'url', '/home',
                                                   'tipo', 'RESUMEN_DE_TURNO', 'reentrega', true) END AS push
                 FROM n)
    SELECT e.push, array_agg(e.employee_id) AS ids FROM e GROUP BY e.push
  LOOP
    PERFORM net.http_post(
      url     := public.push_function_url(),
      headers := public.push_function_headers(),
      body    := g.push || jsonb_build_object('target_type', 'EMPLOYEE', 'target_value', to_jsonb(g.ids)));
    v_push := v_push + 1;
  END LOOP;

  -- Los comunicados programados cuya hora llegó (H13, 2026-10-23).
  v_push := v_push + public.avisos_programados_enviar_push();

  DELETE FROM public.avisos_diferidos WHERE entregado_at < now() - interval '30 days';

  RETURN json_build_object('campana', v_campana, 'envios', v_push);
END;
$function$;
