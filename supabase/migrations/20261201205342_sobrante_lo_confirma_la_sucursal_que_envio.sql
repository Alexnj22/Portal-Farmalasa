-- Lo que llegó de más lo CONFIRMA la sucursal que envió (2026-12-01).
--
-- Decisión del usuario, que cambia el punto 5 de la auditoría de traslados del
-- 2026-11-12. Hasta hoy, la sucursal que recibía declaraba «vino de más» y la
-- base armaba sola un envío desde la de origen, que la misma pantalla de quien
-- recibió despachaba y aceptaba: una persona le sacaba existencia a otra
-- sucursal sin que nadie del otro lado lo confirmara. Al origen le llegaba un
-- aviso DESPUÉS, cuando ya se había movido.
--
-- Lo destapó el 30-nov: Salud 1 mandó 10 SEGURA PLUS a Bodega (E00532), Bodega
-- declaró 10 de más que nunca llegaron, y el sistema le sacó otras 10 a Salud 1
-- (EV73AD8C78-L0). Once personas recibieron el aviso y ninguna lo leyó.
--
-- Ahora:
--   1. `declarar_sobrantes` arma el envío igual, pero marcado
--      `sobrante_estado = 'por_confirmar'`, y le pide la confirmación a la
--      sucursal de origen y a supervisión (`destinatarios_de_faltante`).
--   2. Nada lo despacha mientras está por confirmar: ni el cron
--      (`envios_por_continuar`) ni la edge function (`enviar-producto-erp`).
--   3. `confirmar_sobrante` lo resuelve. Confirmar lo deja listo para pasar
--      (lo pasa la pantalla de quien confirmó y, si se corta, el cron);
--      rechazar lo cancela sin mover nada y le avisa a la sucursal que recibió.
--   4. Quien declaró el sobrante no lo puede confirmar.
SET lock_timeout = '5s';

-- ── 1. Declarar: queda por confirmar y se pide la confirmación ────────────
CREATE OR REPLACE FUNCTION public.declarar_sobrantes(p_request_id uuid, p_sobrantes jsonb, p_actor uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    r          public.approval_requests%ROWTYPE;
    m          jsonb;
    v_familia  text;
    s          jsonb;
    v_pos      integer;
    v_cant     numeric;
    v_nota     text;
    v_notas    text[] := ARRAY[]::text[];
    v_prod     integer;
    v_desc     text;
    v_pres     text;
    v_factor   integer;
    v_estado   text;
    v_items    jsonb := '[]'::jsonb;
    v_total    numeric := 0;
    v_org_erp  integer;
    v_dst_erp  integer;
    v_org_bid  integer;
    v_dst_bid  integer;
    v_org_nom  text;
    v_dst_nom  text;
    v_venc     boolean;
    v_tiene    numeric;
    v_dest     uuid[];
    v_esc      text;
    v_bolsa    text;
    v_ya       uuid;
    v_id       uuid;
    it         jsonb;
BEGIN
    SELECT * INTO r FROM public.approval_requests WHERE id = p_request_id;
    IF r.id IS NULL THEN
        RETURN json_build_object('ok', false, 'error', 'No existe ese paquete.');
    END IF;
    v_familia := CASE r.type
        WHEN 'INVENTORY_TRANSFER_REQUEST' THEN 'solicitud'
        WHEN 'INVENTORY_TRANSFER_PUSH'    THEN 'envio'
        ELSE NULL END;
    IF v_familia IS NULL THEN
        RETURN json_build_object('ok', false, 'error', 'Esa fila no es un traslado entre sucursales.');
    END IF;
    m := coalesce(r.metadata, '{}'::jsonb);
    -- Un sobrante de un sobrante no existe: lo de más ya entró con su envío.
    IF m ? 'sobrante_de' THEN
        RETURN json_build_object('ok', false, 'error', 'Esto ya es el movimiento de un sobrante.');
    END IF;
    IF v_familia = 'solicitud' AND m->'erp_recibido' IS NULL THEN
        RETURN json_build_object('ok', false, 'error', 'El traslado todavía no se recibió.');
    END IF;

    -- Uno por paquete. Uno rechazado (CANCELLED) no cuenta: se puede volver a
    -- declarar después de contar otra vez.
    SELECT id INTO v_ya FROM public.approval_requests
     WHERE type = 'INVENTORY_TRANSFER_PUSH' AND metadata->>'sobrante_de' = r.id::text
       AND status IS DISTINCT FROM 'CANCELLED'
     LIMIT 1;
    IF v_ya IS NOT NULL THEN
        RETURN json_build_object('ok', true, 'envio_id', v_ya, 'ya', true,
                                 'por_confirmar', true,
                                 'origen', m->>'origen_branch_name');
    END IF;

    v_org_erp := nullif(m->>'origen_erp_sucursal_id', '')::integer;
    v_dst_erp := nullif(m->>'erp_sucursal_id', '')::integer;
    v_venc    := coalesce((m->>'origen_vencidos')::boolean, false);
    SELECT em.branch_id, b.name INTO v_org_bid, v_org_nom
      FROM public.erp_sucursal_map em LEFT JOIN public.branches b ON b.id = em.branch_id
     WHERE em.erp_sucursal_id = v_org_erp;
    SELECT em.branch_id, b.name INTO v_dst_bid, v_dst_nom
      FROM public.erp_sucursal_map em LEFT JOIN public.branches b ON b.id = em.branch_id
     WHERE em.erp_sucursal_id = v_dst_erp;
    IF v_org_bid IS NULL OR v_dst_bid IS NULL THEN
        RETURN json_build_object('ok', false, 'error', 'El paquete no dice de qué sucursal salió o a cuál llegó.');
    END IF;

    FOR s IN SELECT * FROM jsonb_array_elements(coalesce(p_sobrantes, '[]'::jsonb)) LOOP
        v_pos  := nullif(s->>'posicion', '')::integer;
        v_cant := nullif(s->>'cantidad', '')::numeric;
        v_nota := nullif(btrim(coalesce(s->>'nota', '')), '');
        CONTINUE WHEN v_pos IS NULL OR v_cant IS NULL OR v_cant <= 0;
        IF v_cant <> trunc(v_cant) THEN
            RETURN json_build_object('ok', false, 'error', 'Lo que vino de más se cuenta en presentaciones enteras.');
        END IF;

        v_prod := NULL; v_desc := NULL; v_pres := NULL; v_factor := NULL; v_estado := NULL;
        IF v_familia = 'envio' THEN
            SELECT l.erp_product_id, l.descripcion, l.presentacion_tipo, l.factor, l.estado
              INTO v_prod, v_desc, v_pres, v_factor, v_estado
              FROM public.envio_linea l
             WHERE l.request_id = r.id AND l.posicion = v_pos;
            IF v_prod IS NOT NULL AND v_estado <> 'aceptada' THEN
                RETURN json_build_object('ok', false,
                    'error', coalesce(v_desc, 'Ese producto') || ' no se recibió: no puede haber venido de más.');
            END IF;
        ELSE
            SELECT nullif(a.it->>'erp_product_id', '')::integer, a.it->>'descripcion',
                   a.it->>'presentacion_tipo', nullif(a.it->>'factor', '')::integer
              INTO v_prod, v_desc, v_pres, v_factor
              FROM jsonb_array_elements(coalesce(m->'items', '[]'::jsonb)) WITH ORDINALITY AS a(it, n)
             WHERE a.n = v_pos + 1;
        END IF;
        IF v_prod IS NULL OR coalesce(v_factor, 0) <= 0 OR nullif(btrim(coalesce(v_pres, '')), '') IS NULL THEN
            RETURN json_build_object('ok', false,
                'error', format('El paquete no tiene un producto completo en la posición %s.', v_pos));
        END IF;

        -- Lo que está en el inventario de la sala de origen, del mismo estante
        -- del que salió la bolsa.
        IF v_venc THEN
            SELECT coalesce(d.unidades, 0) INTO v_tiene FROM public.v_inventario_disponible_vencidos d
             WHERE d.erp_product_id = v_prod AND d.erp_sucursal_id = v_org_erp;
        ELSE
            SELECT coalesce(d.unidades, 0) INTO v_tiene FROM public.v_inventario_disponible d
             WHERE d.erp_product_id = v_prod AND d.erp_sucursal_id = v_org_erp;
        END IF;
        IF coalesce(v_tiene, 0) < v_cant * v_factor THEN
            RETURN json_build_object('ok', false, 'codigo', 'SIN_EXISTENCIA',
                'error', format('%s dice que tiene %s unidades de %s y vinieron %s de más. No se puede pasar a tu sucursal. Avísale a un supervisor o administrador.',
                                coalesce(v_org_nom, 'La sucursal de origen'), coalesce(v_tiene, 0),
                                coalesce(v_desc, 'ese producto'), v_cant * v_factor));
        END IF;

        IF v_items @> jsonb_build_array(jsonb_build_object('erp_product_id', v_prod)) THEN
            RETURN json_build_object('ok', false, 'error', coalesce(v_desc, 'Un producto') || ' está dos veces en lo que vino de más.');
        END IF;
        v_items := v_items || jsonb_build_array(jsonb_build_object(
            'erp_product_id', v_prod, 'descripcion', v_desc, 'presentacion_tipo', v_pres,
            'factor', v_factor, 'cantidad', v_cant));
        v_total := v_total + v_cant * v_factor;
        IF v_nota IS NOT NULL AND NOT (v_nota = ANY (v_notas)) THEN v_notas := v_notas || v_nota; END IF;
    END LOOP;

    IF jsonb_array_length(v_items) = 0 THEN
        RETURN json_build_object('ok', true, 'envio_id', NULL);
    END IF;

    SELECT rd.destinatarios, rd.escalon INTO v_dest, v_esc
      FROM public.resolver_destinatarios_traslado(v_dst_bid) rd;
    v_bolsa := nullif(m->>'codigo_bolsa', '');

    -- La marca que deja pasar este insert por `validar_envio_producto`. Vive
    -- sólo en esta transacción y se borra enseguida.
    PERFORM set_config('portal.sobrante_de', r.id::text, true);
    INSERT INTO public.approval_requests (type, status, employee_id, approver_id, note, metadata)
    VALUES (
        'INVENTORY_TRANSFER_PUSH', 'PENDING', p_actor,
        coalesce(v_dest[1], p_actor),
        coalesce(array_to_string(v_notas, ' · '), 'Llegó de más'),
        jsonb_build_object(
            'origen_erp_sucursal_id', v_org_erp,
            'erp_sucursal_id',        v_dst_erp,
            'origen_branch_id',       v_org_bid,
            'branch_id',              v_dst_bid,
            'origen_branch_name',     v_org_nom,
            'branch_name',            v_dst_nom,
            'origen_vencidos',        v_venc,
            'items',                  v_items,
            'motivo_tipo',            'Sobrante',
            'reason',                 'Llegó de más' || coalesce(' en el paquete ' || v_bolsa, ''),
            'sobrante_de',            r.id,
            'sobrante_familia',       v_familia,
            'sobrante_bolsa',         v_bolsa,
            -- 2026-12-01: nada se mueve hasta que el origen lo confirme.
            'sobrante_estado',        'por_confirmar',
            'destinatarios',          to_jsonb(coalesce(v_dest, ARRAY[]::uuid[])),
            'escalon_aviso',          v_esc,
            'total_unidades',         v_total))
    RETURNING id INTO v_id;
    PERFORM set_config('portal.sobrante_de', '', true);

    -- El aviso no tumba la declaración: si no sale, el envío igual aparece en
    -- la lista de la sucursal de origen para confirmarlo.
    BEGIN
        PERFORM public.pedir_confirmacion_sobrante(v_id);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'pedir_confirmacion_sobrante(%): %', v_id, SQLERRM;
    END;

    RETURN json_build_object('ok', true, 'envio_id', v_id, 'productos', jsonb_array_length(v_items),
                             'por_confirmar', true, 'origen', v_org_nom);
END;
$function$;

-- ── 2. El aviso que pide la confirmación ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.pedir_confirmacion_sobrante(p_envio uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    r        public.approval_requests%ROWTYPE;
    m        jsonb;
    v_org    integer;
    v_dest   uuid[];
    v_lista  text;
    v_titulo text;
    v_cuerpo text;
    v_link   text;
BEGIN
    SELECT * INTO r FROM public.approval_requests WHERE id = p_envio;
    m := coalesce(r.metadata, '{}'::jsonb);
    IF r.id IS NULL OR NOT (m ? 'sobrante_de') THEN RETURN 0; END IF;
    v_org := nullif(m->>'origen_branch_id', '')::integer;

    SELECT string_agg(trim(to_char((it->>'cantidad')::numeric, 'FM999999990.##')) || ' de '
                      || coalesce(it->>'descripcion', 'el producto #' || (it->>'erp_product_id'))
                      || coalesce(' (' || lower(nullif(it->>'presentacion_tipo', '')) || ')', ''), '; ')
      INTO v_lista
      FROM jsonb_array_elements(coalesce(m->'items', '[]'::jsonb)) it;

    v_dest := public.destinatarios_de_faltante(v_org, r.employee_id);
    IF coalesce(array_length(v_dest, 1), 0) = 0 THEN RETURN 0; END IF;

    v_titulo := 'Confirma lo que llegó de más';
    v_cuerpo := coalesce(nullif(m->>'branch_name', ''), 'La sucursal que recibió')
             || ' dice que llegó de más ' || coalesce(v_lista, 'producto')
             || coalesce(' en el paquete ' || nullif(m->>'sobrante_bolsa', ''), '')
             || '. Si lo mandaste, confírmalo. Si no, recházalo. Tu existencia no cambia hasta que lo confirmes.';
    v_link := '/traslados?tab=envios&envio=' || r.id;

    INSERT INTO public.notifications
        (recipient_id, type, title, body, link, metadata, branch_id, created_by)
    SELECT d, 'REQUEST_PENDING', v_titulo, v_cuerpo, v_link,
           jsonb_build_object('request_id', r.id, 'request_type', r.type, 'sobrante', 'POR_CONFIRMAR',
                              'sobrante_de', m->>'sobrante_de'),
           v_org, r.employee_id
      FROM unnest(v_dest) d;

    PERFORM net.http_post(
        url     := public.push_function_url(),
        headers := public.push_function_headers(),
        body    := jsonb_build_object('title', v_titulo, 'message', v_cuerpo, 'url', v_link,
                                      'target_type', 'EMPLOYEE', 'target_value', to_jsonb(v_dest)));

    RETURN array_length(v_dest, 1);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pedir_confirmacion_sobrante(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.pedir_confirmacion_sobrante(uuid) TO service_role;

-- ── 3. Confirmar o rechazar ───────────────────────────────────────────────
-- Puede quien recibe el aviso: la sucursal de origen y supervisión
-- (`destinatarios_de_faltante`), menos quien lo declaró.
CREATE OR REPLACE FUNCTION public.confirmar_sobrante(p_envio uuid, p_confirma boolean, p_nota text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    r       public.approval_requests%ROWTYPE;
    m       jsonb;
    v_yo    uuid := public.auth_employee_id();
    v_org   integer;
    v_dst   integer;
    v_nota  text := nullif(btrim(coalesce(p_nota, '')), '');
    v_avisa uuid[];
    v_lista text;
    v_tit   text;
    v_cpo   text;
    v_link  text;
    v_yo_n  text;
BEGIN
    IF v_yo IS NULL THEN
        RETURN json_build_object('ok', false, 'error', 'Sesión inválida.');
    END IF;
    IF p_confirma IS NULL THEN
        RETURN json_build_object('ok', false, 'error', 'Di si lo mandaste o no.');
    END IF;

    SELECT * INTO r FROM public.approval_requests
     WHERE id = p_envio AND type = 'INVENTORY_TRANSFER_PUSH'
     FOR UPDATE;
    m := coalesce(r.metadata, '{}'::jsonb);
    IF r.id IS NULL OR NOT (m ? 'sobrante_de') THEN
        RETURN json_build_object('ok', false, 'error', 'Eso no es algo que llegó de más.');
    END IF;
    IF r.status <> 'PENDING' OR coalesce(m->>'sobrante_estado', '') <> 'por_confirmar' THEN
        RETURN json_build_object('ok', false, 'codigo', 'YA_RESUELTO',
                                 'error', 'Esto ya se resolvió.', 'estado', m->>'sobrante_estado');
    END IF;
    IF EXISTS (SELECT 1 FROM public.envio_linea l WHERE l.request_id = r.id AND l.enviado_at IS NOT NULL) THEN
        RETURN json_build_object('ok', false, 'codigo', 'YA_RESUELTO', 'error', 'Esto ya se pasó.');
    END IF;

    v_org := nullif(m->>'origen_branch_id', '')::integer;
    v_dst := nullif(m->>'branch_id', '')::integer;
    IF v_yo = r.employee_id THEN
        RETURN json_build_object('ok', false,
            'error', 'Tú lo declaraste: lo tiene que confirmar la sucursal que lo envió.');
    END IF;
    IF NOT (v_yo = ANY (public.destinatarios_de_faltante(v_org, r.employee_id))) THEN
        RETURN json_build_object('ok', false,
            'error', 'Esto lo confirma ' || coalesce(m->>'origen_branch_name', 'la sucursal que lo envió') || ' o un supervisor.');
    END IF;
    IF NOT p_confirma AND v_nota IS NULL THEN
        RETURN json_build_object('ok', false, 'error', 'Escribe qué pasó para avisarle a la otra sucursal.');
    END IF;

    SELECT name INTO v_yo_n FROM public.employees WHERE id = v_yo;

    IF p_confirma THEN
        UPDATE public.approval_requests
           SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
                   'sobrante_estado', 'confirmado',
                   'sobrante_confirmado_por', v_yo,
                   'sobrante_confirmado_at', now(),
                   'sobrante_nota_origen', v_nota),
               updated_at = now()
         WHERE id = r.id;
        RETURN json_build_object('ok', true, 'estado', 'confirmado');
    END IF;

    -- Rechazado: no se movió nada, y no se va a mover.
    UPDATE public.approval_requests
       SET status = 'CANCELLED',
           approver_id = v_yo,
           approver_note = v_nota,
           metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
               'sobrante_estado', 'rechazado',
               'sobrante_rechazado_por', v_yo,
               'sobrante_rechazado_at', now(),
               'cancelado_at', now(), 'cancelado_por', v_yo),
           updated_at = now()
     WHERE id = r.id;
    UPDATE public.envio_linea
       SET estado = 'cancelada',
           error = 'La sucursal que envió dijo que no mandó de más: ' || v_nota,
           updated_at = now()
     WHERE request_id = r.id AND enviado_at IS NULL;

    -- A quien lo declaró y a la sucursal que recibió.
    SELECT array_agg(DISTINCT x) INTO v_avisa
      FROM unnest(ARRAY[r.employee_id]
                  || coalesce((SELECT rd.destinatarios FROM public.resolver_destinatarios_traslado(v_dst) rd),
                              ARRAY[]::uuid[])) x
     WHERE x IS NOT NULL AND x <> v_yo;

    SELECT string_agg(trim(to_char((it->>'cantidad')::numeric, 'FM999999990.##')) || ' de '
                      || coalesce(it->>'descripcion', 'el producto'), '; ')
      INTO v_lista
      FROM jsonb_array_elements(coalesce(m->'items', '[]'::jsonb)) it;

    v_tit  := 'No se confirmó lo que llegó de más';
    v_cpo  := coalesce(m->>'origen_branch_name', 'La sucursal que envió') || ' dice que no mandó de más '
           || coalesce(v_lista, 'ese producto')
           || coalesce(' en el paquete ' || nullif(m->>'sobrante_bolsa', ''), '')
           || ': «' || v_nota || '». Tu existencia no cambió. Cuenta otra vez y, si sigue sobrando, avísale a un supervisor.';
    v_link := '/traslados?tab=envios&envio=' || r.id;

    IF coalesce(array_length(v_avisa, 1), 0) > 0 THEN
        INSERT INTO public.notifications
            (recipient_id, type, title, body, link, metadata, branch_id, created_by)
        SELECT d, 'REQUEST_DECIDED', v_tit, v_cpo, v_link,
               jsonb_build_object('request_id', r.id, 'request_type', r.type, 'sobrante', 'RECHAZADO',
                                  'sobrante_de', m->>'sobrante_de'),
               v_dst, v_yo
          FROM unnest(v_avisa) d;
        BEGIN
            PERFORM net.http_post(
                url     := public.push_function_url(),
                headers := public.push_function_headers(),
                body    := jsonb_build_object('title', v_tit, 'message', v_cpo, 'url', v_link,
                                              'target_type', 'EMPLOYEE', 'target_value', to_jsonb(v_avisa)));
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'push sobrante rechazado %: %', r.id, SQLERRM;
        END;
    END IF;

    RETURN json_build_object('ok', true, 'estado', 'rechazado');
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.confirmar_sobrante(uuid, boolean, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.confirmar_sobrante(uuid, boolean, text) TO authenticated, service_role;

-- ── 4. El cron no despacha lo que está por confirmar ──────────────────────
CREATE OR REPLACE FUNCTION public.envios_por_continuar(p_minutos integer DEFAULT 10)
 RETURNS TABLE(request_id uuid, faltan integer, desde timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
    SELECT r.id,
           count(*) FILTER (WHERE l.estado = 'por_enviar')::integer,
           min(coalesce((r.metadata->>'despachado_at')::timestamptz, r.created_at))
      FROM public.approval_requests r
      JOIN public.envio_linea l ON l.request_id = r.id
     WHERE r.type = 'INVENTORY_TRANSFER_PUSH'
       AND r.status = 'PENDING'
       -- Lo que llegó de más espera a que la sucursal de origen lo confirme
       -- (2026-12-01): despacharlo antes es mover existencia sin su palabra.
       AND coalesce(r.metadata->>'sobrante_estado', '') <> 'por_confirmar'
       -- Con el candado vivo hay una corrida en curso: no se pisa.
       AND (r.metadata->>'despachando_at' IS NULL
            OR (r.metadata->>'despachando_at')::timestamptz < now() - interval '3 minutes')
       -- Y sólo lo que ya ESTUVO en marcha: un envío recién creado lo despacha
       -- la pantalla que lo armó, y adelantarse le quitaría a esa persona el
       -- resultado que está esperando en el modal.
       AND coalesce((r.metadata->>'despachado_at')::timestamptz, r.created_at) < now() - make_interval(mins => greatest(1, p_minutos))
     GROUP BY r.id
    -- `por_enviar` y NO `error`: una línea en error se cerró a propósito —un
    -- lote que no alcanza, una presentación que cambió— y reintentarla a ciegas
    -- cada diez minutos sería pelearse con el sistema para siempre. Ésas las
    -- retoma una persona desde la tarjeta.
    HAVING count(*) FILTER (WHERE l.estado = 'por_enviar') > 0
     ORDER BY 3
     LIMIT 20;
$function$;

-- ── 5. La pantalla necesita saber que es un sobrante y en qué está ────────
CREATE OR REPLACE FUNCTION public.envios_json(p_ids uuid[])
 RETURNS TABLE(id uuid, j json)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT t.id, to_json(t) FROM (
    SELECT r.id, r.status, r.created_at, r.updated_at,
           r.employee_id, r.approver_id, r.approver_note,
           r.metadata->>'codigo_bolsa'                             AS codigo_bolsa,
           r.metadata->>'motivo_tipo'                              AS motivo_tipo,
           coalesce(nullif(r.metadata->>'reason',''), r.note)      AS reason,
           CASE WHEN jsonb_typeof(r.metadata->'evidencia_urls') = 'array'
                THEN r.metadata->'evidencia_urls' ELSE '[]'::jsonb END AS evidencia_urls,
           nullif(r.metadata->>'origen_branch_id','')::integer     AS origen_branch_id,
           r.metadata->>'origen_branch_name'                       AS origen_branch_name,
           nullif(r.metadata->>'origen_erp_sucursal_id','')::integer AS origen_erp_sucursal_id,
           coalesce((r.metadata->>'origen_vencidos')::boolean, false) AS origen_vencidos,
           nullif(r.metadata->>'branch_id','')::integer            AS branch_id,
           r.metadata->>'branch_name'                              AS branch_name,
           nullif(r.metadata->>'erp_sucursal_id','')::integer      AS erp_sucursal_id,
           r.metadata->>'sobrante_de'                              AS sobrante_de,
           r.metadata->>'sobrante_estado'                          AS sobrante_estado,
           r.metadata->>'sobrante_bolsa'                           AS sobrante_bolsa,
           (SELECT coalesce(json_agg(json_build_object(
                      'id', l.id, 'posicion', l.posicion,
                      'erp_product_id', l.erp_product_id, 'descripcion', l.descripcion,
                      'presentacion_tipo', l.presentacion_tipo, 'factor', l.factor,
                      'cantidad', l.cantidad, 'unidades', l.unidades,
                      'estado', l.estado, 'id_traslado', l.id_traslado,
                      'id_traslado_devolucion', l.id_traslado_devolucion,
                      'aviso', l.aviso, 'error', l.error,
                      'motivo_rechazo', l.motivo_rechazo, 'nota_rechazo', l.nota_rechazo,
                      'decidido_por', l.decidido_por, 'decidido_at', l.decidido_at,
                      'enviado_at', l.enviado_at, 'recibido_at', l.recibido_at,
                      'devuelto_at', l.devuelto_at) ORDER BY l.posicion), '[]'::json)
              FROM public.envio_linea l WHERE l.request_id = r.id) AS lineas
      FROM public.approval_requests r
     WHERE r.id = ANY (p_ids) AND r.type = 'INVENTORY_TRANSFER_PUSH'
  ) t;
$function$;
