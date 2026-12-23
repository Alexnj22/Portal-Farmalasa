-- Horario del teléfono para administración (2026-12-22, decisión del usuario):
-- lo no urgente suena de 8:00 a. m. a 6:00 p. m.; lo urgente (fallas del portal
-- y caja), de 7:00 a. m. a 11:00 p. m. Los mensajes, reservas y encargos de
-- clientes, en el horario de la sucursal de que se tratan; sin sucursal (todo
-- el chat), mientras haya alguna abierta. Las sucursales no cambian.
-- Qué es urgente vive en `avisos_clase`; a quién le suena todo a cualquier hora,
-- en `avisos_sin_horario`. Un tipo sin clase se trata como urgente.
-- La campana de administración recibe siempre al momento: sólo espera el sonido.
SET lock_timeout = '5s';

CREATE TABLE public.avisos_clase (
  tipo       text NOT NULL,
  subtipo    text NOT NULL DEFAULT '',
  clase      text NOT NULL CHECK (clase IN ('urgente', 'normal', 'cliente', 'por_decidir')),
  motivo     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tipo, subtipo)
);
COMMENT ON TABLE public.avisos_clase IS
  'Clase de cada aviso para el horario del teléfono de administración. subtipo = metadata.request_type; vacío = todo el tipo. cliente = en el horario de la sucursal del aviso; sin sucursal, mientras haya alguna abierta. por_decidir se trata como urgente.';
ALTER TABLE public.avisos_clase ENABLE ROW LEVEL SECURITY;
CREATE POLICY bloqueo_global ON public.avisos_clase AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY avisos_clase_select ON public.avisos_clase FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.avisos_clase FROM anon, authenticated;
GRANT SELECT ON public.avisos_clase TO authenticated;
GRANT ALL ON public.avisos_clase TO service_role;

CREATE TABLE public.avisos_sin_horario (
  employee_id uuid PRIMARY KEY REFERENCES public.employees(id) ON DELETE CASCADE,
  motivo      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.avisos_sin_horario IS
  'Personas a las que el teléfono les suena a cualquier hora.';
ALTER TABLE public.avisos_sin_horario ENABLE ROW LEVEL SECURITY;
CREATE POLICY bloqueo_global ON public.avisos_sin_horario AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY avisos_sin_horario_select ON public.avisos_sin_horario FOR SELECT TO authenticated
  USING (employee_id = (SELECT public.auth_employee_id()));
REVOKE ALL ON public.avisos_sin_horario FROM anon, authenticated;
GRANT SELECT ON public.avisos_sin_horario TO authenticated;
GRANT ALL ON public.avisos_sin_horario TO service_role;

INSERT INTO public.avisos_sin_horario (employee_id, motivo)
SELECT id, 'Pidió recibirlos todos a cualquier hora (2026-12-22)'
  FROM public.employees WHERE id = 'bbc796d7-7435-495b-9306-a2115f44a18f';

INSERT INTO public.avisos_clase (tipo, subtipo, clase, motivo) VALUES
  -- Fallas del portal
  ('ERROR_PORTAL', '', 'urgente', 'falla'),
  ('SYNC_SALUD', '', 'urgente', 'falla'),
  ('SISTEMA_REINICIO', '', 'urgente', 'falla'),
  ('SISTEMA_SERVICIO_FALLANDO', '', 'urgente', 'falla'),
  ('SISTEMA_SERVICIO_NORMAL', '', 'urgente', 'falla'),
  ('SISTEMA_INGRESO_SIN_CAJA', '', 'urgente', 'falla'),
  ('SISTEMA_FOTO_SIN_LLEGAR', '', 'urgente', 'falla'),
  ('PUNTOS_MOTOR_DETENIDO', '', 'urgente', 'falla'),
  ('PUNTOS_MOTOR_FALLA', '', 'urgente', 'falla'),
  ('PUNTOS_CRON_FALLA', '', 'urgente', 'falla'),
  -- Caja
  ('CORTE_NUEVO', '', 'urgente', 'caja'),
  ('CORTE_PENDIENTE', '', 'urgente', 'caja'),
  ('CORTE_DESCARTADO', '', 'urgente', 'caja'),
  ('CORTE_DIFERENCIA_AYER', '', 'urgente', 'caja'),
  ('CORTE_DIFERENCIAS_PENDIENTES', '', 'urgente', 'caja'),
  ('CIERRE_DEL_DIA', '', 'urgente', 'caja'),
  ('DIA_SIN_CIERRE', '', 'urgente', 'caja'),
  ('APERTURAS_DE_LA_MANANA', '', 'urgente', 'caja'),
  ('CAJA_PENDIENTE', '', 'urgente', 'caja'),
  ('CAJA_BOLSA', '', 'urgente', 'caja'),
  ('CAJA_INGRESO_SIN_ENVIAR', '', 'urgente', 'caja'),
  ('bolsa_no_cuadra', '', 'urgente', 'caja'),
  ('bolsa_de_corte_descartado', '', 'urgente', 'caja'),
  ('DEPOSITO_BANCO', '', 'urgente', 'caja'),
  ('PREVENTA_COBRO_DISTINTO', '', 'urgente', 'caja'),
  ('REQUEST_AUTO_APPLIED', '', 'urgente', 'caja'),
  ('REQUEST_PENDING', 'CAJA_INGRESO_AUTORIZACION', 'urgente', 'caja'),
  ('REQUEST_PENDING', 'CAJA_MOVIMIENTO_CHANGE', 'urgente', 'caja'),
  ('REQUEST_PENDING', 'ABONO_APROBACION', 'urgente', 'caja'),
  ('REQUEST_PENDING', 'ABONO_CREDITO_CHANGE', 'urgente', 'caja'),
  ('REQUEST_DECIDED', 'CAJA_INGRESO_AUTORIZACION', 'urgente', 'caja'),
  -- Por decidir: se tratan como urgentes
  ('REQUEST_PENDING', 'ANNULMENT_REQUEST', 'por_decidir', 'anular una factura: hay un cliente esperando'),
  ('REQUEST_PENDING', 'PAYMENT_CHANGE_REQUEST', 'por_decidir', 'cambia el efectivo del corte'),
  ('REQUEST_PENDING', 'CLIENT_CHANGE_REQUEST', 'por_decidir', 'corrige una factura del día'),
  ('REQUEST_PENDING', 'VENDOR_CHANGE_REQUEST', 'por_decidir', 'corrige una factura del día'),
  ('REQUEST_PENDING', '', 'por_decidir', 'solicitudes de otro tipo'),
  ('REQUEST_DECIDED', '', 'por_decidir', 'respuesta a lo que uno pidió'),
  ('REQUEST_RESOLVED', '', 'por_decidir', 'mezcla traslados y bolsas de efectivo'),
  ('SYSTEM', '', 'por_decidir', 'mezcla fallas, facturas con error y tareas'),
  ('SALES_ALERT', '', 'por_decidir', 'factura sin sello del MH'),
  ('VENTA_DESAPARECIDA', '', 'por_decidir', 'factura emitida que se eliminó'),
  ('ANULACION_PERIODO_CERRADO', '', 'por_decidir', 'factura anulada de un mes ya declarado'),
  ('SEGURIDAD_VIGILANCIA', '', 'por_decidir', 'seguridad del portal'),
  ('DESCARGA_GRANDE', '', 'por_decidir', 'seguridad del portal'),
  ('DATOS_INCIDENTE', '', 'por_decidir', 'incidente de datos con plazo de 72 horas'),
  ('RECUPERAR_CONTRASENA', '', 'por_decidir', 'alguien no puede entrar'),
  ('CSSP_CAIDO', '', 'por_decidir', 'falla de una consulta externa'),
  ('CREDITO_VENCIDO', '', 'por_decidir', 'créditos: sale a las 8:00 a. m.'),
  ('PUNTOS_IRREGULAR', '', 'por_decidir', 'posible abuso de puntos'),
  ('PUNTOS_SIN_SALDO', '', 'por_decidir', 'canje de más en una venta'),
  ('PRECIO_DETENIDO', '', 'por_decidir', 'un precio que no cambió'),
  -- Mensajes, reservas y encargos: en el horario de la sucursal
  ('CHAT_CLIENTE', '', 'cliente', 'mensaje de un cliente'),
  ('CHAT_INCUMPLIMIENTO', '', 'cliente', 'mensaje de un cliente sin contestar'),
  ('RESERVA_APP', '', 'cliente', 'reserva'),
  ('ENCARGO_APP', '', 'cliente', 'encargo'),
  ('RECETA_APP', '', 'cliente', 'receta de una reserva'),
  ('RECETA_SIN_REVISAR', '', 'cliente', 'receta de una reserva'),
  -- No urgente
  ('REQUEST_PENDING', 'INVENTORY_LOAD_REQUEST', 'normal', 'inventario'),
  ('REQUEST_PENDING', 'INVENTORY_DISCARD_REQUEST', 'normal', 'inventario'),
  ('REQUEST_PENDING', 'INVENTORY_TRANSFER_REQUEST', 'normal', 'inventario'),
  ('REQUEST_PENDING', 'INVENTORY_TRANSFER_PUSH', 'normal', 'inventario'),
  ('REQUEST_RESOLVED', 'INVENTORY_TRANSFER_REQUEST', 'normal', 'inventario'),
  ('REQUEST_RESOLVED', 'INVENTORY_TRANSFER_PUSH', 'normal', 'inventario'),
  ('REQUEST_RESOLVED', 'INVENTORY_LOAD_REQUEST', 'normal', 'inventario'),
  ('REQUEST_RESOLVED', 'INVENTORY_DISCARD_REQUEST', 'normal', 'inventario'),
  ('MINMAX_PENDING', '', 'normal', 'inventario'),
  ('MINMAX_DECIDED', '', 'normal', 'inventario'),
  ('PRESENTACION_REPETIDA', '', 'normal', 'catálogo'),
  ('PRODUCTOS_SIN_VENTA', '', 'normal', 'inventario'),
  ('PRODUCTO_ERROR_REPORTADO', '', 'normal', 'catálogo'),
  ('PRODUCTO_ERROR_RESPUESTA', '', 'normal', 'catálogo'),
  ('CONTEO_CICLICO', '', 'normal', 'inventario'),
  ('VENCE_CORTO', '', 'normal', 'inventario'),
  ('PEDIDO_TRACKING', '', 'normal', 'pedidos'),
  ('PEDIDO_LLEGADA', '', 'normal', 'pedidos'),
  ('PEDIDO_DIFERENCIA', '', 'normal', 'pedidos'),
  ('PEDIDO_DIFERENCIA_VENCIDA', '', 'normal', 'pedidos'),
  ('PEDIDO_PROBLEMA', '', 'normal', 'pedidos'),
  ('PEDIDO_REGLA_PENDIENTE', '', 'normal', 'pedidos'),
  ('TRASLADO_RESPALDO', '', 'normal', 'traslados'),
  ('TRASLADO_SIN_APROBAR', '', 'normal', 'traslados'),
  ('TRASLADO_SIN_ENTREGAR', '', 'normal', 'traslados'),
  ('COMPRA_REPARTO', '', 'normal', 'compras'),
  ('COMPRA_NOTA_CREDITO', '', 'normal', 'compras'),
  ('COMPRA_MARGEN_BAJO', '', 'normal', 'compras'),
  ('COMPRA_PEDIDO_VENCE', '', 'normal', 'compras'),
  ('COMPRAS_CUADRE', '', 'normal', 'libros'),
  ('VENTAS_CUADRE', '', 'normal', 'libros'),
  ('PROVEEDOR_DUPLICADO', '', 'normal', 'compras'),
  ('FACTURA_SALA', '', 'normal', 'compras'),
  ('NUMERO_CONTROL', '', 'normal', 'libros'),
  ('DTE_RECHAZO', '', 'normal', 'libros'),
  ('DTE_SIN_SELLO', '', 'normal', 'libros'),
  ('DTE_SELLO_TARDIO', '', 'normal', 'libros'),
  ('DTE_DATO_PEDIDO', '', 'normal', 'libros'),
  ('BITACORA_POR_VENCER', '', 'normal', 'bitácoras'),
  ('BITACORA_ANOMALIA', '', 'normal', 'bitácoras'),
  ('CUADRE_ANTIBIOTICOS', '', 'normal', 'libro bajo receta'),
  ('LIBRO_LOTE_POR_REVISAR', '', 'normal', 'libro bajo receta'),
  ('LIBRO_LOTE_POR_CONFIRMAR', '', 'normal', 'libro bajo receta'),
  ('LIBRO_LOTE_ATRASADO', '', 'normal', 'libro bajo receta'),
  ('RECETA_SOLICITADA', '', 'normal', 'recetas'),
  ('RECETA_SOLICITADA_RESPUESTA', '', 'normal', 'recetas'),
  ('DOCUMENT_EXPIRY', '', 'normal', 'personal'),
  ('CIERRE_QUINCENA', '', 'normal', 'personal'),
  ('METAS_PROPUESTAS', '', 'normal', 'metas'),
  ('METAS_POR_APROBAR', '', 'normal', 'metas'),
  ('METAS_APROBADAS', '', 'normal', 'metas'),
  ('METAS_AJUSTADA', '', 'normal', 'metas'),
  ('METAS_RECORDATORIO', '', 'normal', 'metas'),
  ('METAS_CIERRE_EMPRESA', '', 'normal', 'metas'),
  ('METAS_CIERRE_SALA', '', 'normal', 'metas'),
  ('PROMO_VENTA_ERROR', '', 'normal', 'promociones'),
  ('PROMO_CERRADA', '', 'normal', 'promociones'),
  ('PROMO_LOTE_BAJO', '', 'normal', 'promociones'),
  ('PROMO_RESUMEN', '', 'normal', 'promociones'),
  ('PROMO_EXCEDENTE', '', 'normal', 'promociones'),
  ('MARKETING', '', 'normal', 'marketing'),
  ('GALERIA', '', 'normal', 'marketing'),
  ('ENCUESTAS', '', 'normal', 'clientes'),
  ('MAYORISTA_SOLICITUD', '', 'normal', 'clientes'),
  ('RECLAMO_CLIENTE', '', 'normal', 'clientes'),
  ('DATOS_PLAZO', '', 'normal', 'clientes'),
  ('PUNTOS_SIN_PRECIO', '', 'normal', 'puntos'),
  ('RESUMEN_MANANA', '', 'normal', 'resumen'),
  ('APP_PERSONAL_LISTA', '', 'normal', 'novedades'),
  ('NEW_PRODUCTS_DAILY', '', 'normal', 'catálogo'),
  ('CARTERA_ATRASADA', '', 'normal', 'distribuidora'),
  ('CARTERA_ATRASADA_RESUMEN', '', 'normal', 'distribuidora'),
  ('RESERVA_VENCIDA', '', 'normal', 'distribuidora');

CREATE FUNCTION public.aviso_es_de_administracion(p_employee uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.employees e
                  WHERE e.id = p_employee AND e.role_id IN (2, 3, 11, 13, 33, 34, 36));
$function$;
REVOKE EXECUTE ON FUNCTION public.aviso_es_de_administracion(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aviso_es_de_administracion(uuid) TO service_role;

-- Cambia la firma: la vieja se quita para que no queden dos.
DROP FUNCTION public.aviso_ventana(uuid, timestamptz);
CREATE FUNCTION public.aviso_ventana(p_employee uuid, p_ts timestamp with time zone DEFAULT now(),
                                     p_tipo text DEFAULT NULL::text, p_subtipo text DEFAULT NULL::text,
                                     p_sucursal bigint DEFAULT NULL::bigint)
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
      SELECT min(public.hora_del_horario(b.weekly_hours -> (extract(dow FROM v_dia)::int::text) ->> 'start')), max(h.cierra)
        INTO v_abre, v_cierra
        FROM public.branches b
        CROSS JOIN LATERAL (SELECT public.sala_hora_de_cierre(b.id, v_dia) AS cierra) h
       WHERE h.cierra IS NOT NULL
         AND CASE WHEN v_suc IS NULL THEN b.type = 'FARMACIA' ELSE b.id = v_suc END;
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
REVOKE EXECUTE ON FUNCTION public.aviso_ventana(uuid, timestamptz, text, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aviso_ventana(uuid, timestamptz, text, text, bigint) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.avisos_horario_notificacion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_abre timestamptz;
BEGIN
  -- La entrega de la cola ya decidió que es hora.
  IF current_setting('avisos.entregando', true) = 'on' THEN RETURN NEW; END IF;
  -- Administración ve la campana al momento; el teléfono lo decide
  -- `avisos_filtrar_push` cuando llega el envío (2026-12-22).
  IF public.aviso_es_de_administracion(NEW.recipient_id) THEN RETURN NEW; END IF;
  v_abre := public.aviso_ventana(NEW.recipient_id, now());
  IF v_abre IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.avisos_diferidos (employee_id, entregar_en, notificacion, con_push)
  VALUES (NEW.recipient_id, v_abre, to_jsonb(NEW), coalesce(current_setting('avisos.con_push', true), '') = 'on');
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.avisos_filtrar_push(p_ids uuid[], p_payload jsonb)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_id   uuid;
  v_abre timestamptz;
  v_ok   uuid[] := '{}';
  v_push jsonb := coalesce(p_payload, '{}'::jsonb) - 'target_type' - 'target_value';
  v_tipo text;
  v_sub  text;
  v_suc  bigint;
BEGIN
  FOREACH v_id IN ARRAY coalesce(p_ids, '{}') LOOP
    v_tipo := v_push->>'tipo';
    v_sub  := v_push->>'subtipo';
    v_suc  := (v_push->>'sucursal')::bigint;
    -- Muchas funciones mandan el envío sin decir el tipo. La fila de la campana
    -- se escribió en la misma operación, con el mismo título: de ahí sale. Si no
    -- aparece, el aviso se trata como urgente.
    IF v_tipo IS NULL AND NOT v_push ? 'announcement_id'
       AND public.aviso_es_de_administracion(v_id) THEN
      SELECT n.type, n.metadata->>'request_type', n.branch_id INTO v_tipo, v_sub, v_suc
        FROM public.notifications n
       WHERE n.recipient_id = v_id AND n.title = v_push->>'title'
         AND n.created_at > now() - interval '15 minutes'
       ORDER BY n.created_at DESC LIMIT 1;
    END IF;
    v_abre := public.aviso_ventana(v_id, now(), v_tipo, v_sub, v_suc);
    IF v_abre IS NULL THEN
      v_ok := v_ok || v_id;
    ELSE
      INSERT INTO public.avisos_diferidos (employee_id, entregar_en, push)
      VALUES (v_id, v_abre, v_push);
    END IF;
  END LOOP;
  RETURN v_ok;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notify_employees(p_recipients uuid[], p_type text, p_title text, p_body text DEFAULT ''::text, p_link text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb, p_push boolean DEFAULT false, p_branch_id integer DEFAULT NULL::integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_actor uuid := public.auth_employee_id();
  v_targets uuid[];
  v_ya uuid[];
BEGIN
  SELECT array_agg(DISTINCT e.id) INTO v_targets
  FROM public.employees e
  WHERE e.id = ANY(p_recipients)
    AND (v_actor IS NULL OR e.id <> v_actor);

  IF v_targets IS NULL THEN RETURN 0; END IF;

  PERFORM set_config('avisos.con_push', CASE WHEN p_push THEN 'on' ELSE '' END, true);
  WITH ins AS (
    INSERT INTO public.notifications (recipient_id, type, title, body, link, metadata, branch_id, created_by)
    SELECT t, p_type, p_title, COALESCE(p_body, ''), p_link, COALESCE(p_metadata, '{}'::jsonb), p_branch_id, v_actor
    FROM unnest(v_targets) t
    RETURNING recipient_id
  )
  SELECT array_agg(recipient_id) INTO v_ya FROM ins;
  PERFORM set_config('avisos.con_push', '', true);

  IF p_push AND v_ya IS NOT NULL THEN
    PERFORM net.http_post(
      url     := public.push_function_url(),
      headers := public.push_function_headers(),
      body    := jsonb_build_object(
        'title', p_title,
        -- La línea corta del teléfono (24-sep); sin datos, el cuerpo de siempre.
        'message', public.texto_de_push(p_type, COALESCE(p_body, ''), p_metadata),
        'url', COALESCE(p_link, '/home'),
        -- Para el horario del teléfono de administración (`avisos_clase`).
        'tipo', p_type,
        'subtipo', p_metadata->>'request_type',
        'sucursal', p_branch_id,
        'target_type', 'EMPLOYEE',
        'target_value', to_jsonb(v_ya)
      )
    );
  END IF;

  RETURN cardinality(v_targets);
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

  -- Los envíos sin campana: uno por contenido, a todos los que lo esperaban.
  FOR g IN
    SELECT push, array_agg(DISTINCT employee_id) AS ids
      FROM _avisos_entrega d
     WHERE push IS NOT NULL
       -- Administración ya tenía el aviso en la campana (2026-12-22): si lo leyó
       -- o lo borró mientras esperaba, el teléfono no suena. Con otro del mismo
       -- título todavía sin leer, sí.
       AND NOT (public.aviso_es_de_administracion(d.employee_id)
                AND (SELECT coalesce(bool_and(n.read_at IS NOT NULL OR n.deleted_at IS NOT NULL), false)
                       FROM public.notifications n
                      WHERE n.recipient_id = d.employee_id AND n.title = d.push->>'title'
                        AND n.created_at BETWEEN d.created_at - interval '15 minutes' AND d.created_at))
     GROUP BY push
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
