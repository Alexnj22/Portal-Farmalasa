-- jsonb-agg: chicos — el carrito (20 renglones como máximo) y los avisos de UNA reserva, que ya estaban así.
-- Compra sin cuenta en la app de clientes. Nace APAGADA
-- (`app_ajustes.invitado_activo`). El pedido viaja como borrador en la fila del
-- cobro y nace al pagar, igual que el de quien tiene cuenta: `n1co-pagos` no
-- cambia. Necesita antes `telefono_compartido_no_abre_cuentas`.
SET lock_timeout = '5s';

-- Un 2x1 se reserva como 1 (la caja cobra 1 y el regalo va fuera de la
-- factura), pero aparta y entrega `lleva` unidades.
ALTER TABLE public.app_reservas ADD COLUMN IF NOT EXISTS lleva smallint NOT NULL DEFAULT 1 CHECK (lleva BETWEEN 1 AND 20);

ALTER TABLE public.app_ajustes ADD COLUMN IF NOT EXISTS invitado_activo boolean NOT NULL DEFAULT false;

CREATE TABLE public.app_reservas_invitado (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clave_huella      text NOT NULL UNIQUE,          -- sha256 de la clave de envío
  token_huella      text UNIQUE,                   -- sha256 del token; el token no se guarda
  sal               text,
  anulada_at        timestamptz,                   -- esa clave nunca creará una reserva
  aviso_huella      text,                          -- ya se le pidió el nombre completo
  origen_huella     text,                          -- la red de donde vino, para el tope
  pedido            text UNIQUE CHECK (pedido ~ '^P-[A-Z0-9]{6}$'),
  pago_id           bigint UNIQUE REFERENCES public.app_reservas_pagos(id),
  branch_id         bigint REFERENCES public.branches(id),
  total             numeric CHECK (total > 0),
  terminos_version  text,
  nombres           text,
  apellidos         text,
  documento         text,
  telefono          text,
  customer_id       bigint REFERENCES public.customers(id),
  ficha_por         text CHECK (ficha_por IN ('dui', 'telefono', 'nueva', 'por_revisar', 'cuenta')),
  ficha_nota        text,
  enlace_tomado_at  timestamptz,                   -- candado: un solo enlace por reserva
  revisado_at       timestamptz,                   -- última vez que se mandó a preguntar al cobro
  preguntado_at     timestamptz,                   -- última vez que se le preguntó de verdad
  avisado_at        timestamptz,                   -- administración ya sabe que el cobro no contesta
  vencida_at        timestamptz,                   -- el cobro dijo que NO está pagada
  pagada_at         timestamptz,                   -- nació el pedido (= borrador_creado_at del pago)
  datos_borrados_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (anulada_at IS NOT NULL OR (token_huella IS NOT NULL AND pedido IS NOT NULL AND pago_id IS NOT NULL
         AND branch_id IS NOT NULL AND total IS NOT NULL))
);
CREATE INDEX app_reservas_invitado_branch_idx   ON public.app_reservas_invitado (branch_id);
CREATE INDEX app_reservas_invitado_customer_idx ON public.app_reservas_invitado (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX app_reservas_invitado_origen_idx   ON public.app_reservas_invitado (origen_huella, created_at);
CREATE INDEX app_reservas_invitado_aviso_idx    ON public.app_reservas_invitado (aviso_huella) WHERE aviso_huella IS NOT NULL;
-- Las que siguen sin pagar ni vencer: casi siempre un puñado.
CREATE INDEX app_reservas_invitado_abiertas_idx ON public.app_reservas_invitado (created_at)
  WHERE anulada_at IS NULL AND vencida_at IS NULL AND pagada_at IS NULL;
ALTER TABLE public.app_reservas_invitado ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_reservas_invitado FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.app_reservas_invitado TO service_role;
CREATE POLICY app_reservas_invitado_servicio ON public.app_reservas_invitado FOR ALL TO service_role USING (true) WITH CHECK (true);
COMMENT ON TABLE public.app_reservas_invitado IS
  'Compras sin cuenta de la app de clientes. Sólo la toca el servidor: ni anon ni el portal la leen directo.';

-- ── El precio sin cuenta: lo que se muestra y lo que se cobra, de UN sitio ──
-- Público (`descuento_1`) si existe y es menor que el Regular; si no, Regular.
-- Con un 2x1 publicado, vigente, no exclusivo y sin nivel, la promoción ES el
-- precio: una unidad del carrito = una promoción (`lleva` unidades). Si la
-- oferta es sólo de algunas sucursales no se vende sin cuenta (`vendible`).
CREATE FUNCTION public.app_precios_invitado(p_ids integer[])
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
             'product_id', x.product_id, 'factor', x.factor, 'tipo', x.tipo, 'regular', x.regular,
             'precio_vip', x.vip, 'precio_publico', coalesce(o.precio, x.publico), 'lleva', o.lleva,
             'vendible', NOT coalesce(o.por_sucursal, false))), '[]'::json)
      FROM (SELECT DISTINCT ON (pp.product_id, coalesce(pp.factor, 1))
                   pp.product_id, coalesce(pp.factor, 1) AS factor, pre.tipo, round(pp.vineta, 2) AS regular,
                   CASE WHEN pp.vip > 0 AND pp.vip < pp.vineta THEN round(pp.vip, 2) END AS vip,
                   CASE WHEN pp.descuento_1 > 0 AND pp.descuento_1 < pp.vineta
                        THEN round(pp.descuento_1, 2) ELSE round(pp.vineta, 2) END AS publico
              FROM public.product_precios pp LEFT JOIN public.presentaciones pre ON pre.id = pp.id_presentacion
             WHERE pp.product_id = ANY (p_ids[1:300]) AND pp.activo AND pp.vineta > 0
             ORDER BY pp.product_id, coalesce(pp.factor, 1), pp.vineta DESC) x
      LEFT JOIN LATERAL (
        SELECT round(r.precio, 2) AS precio, r.lleva, (of.branch_ids IS NOT NULL AND cardinality(of.branch_ids) > 0) AS por_sucursal
          FROM public.promocion_reglas r
          JOIN public.ofertas_clientes of ON of.promocion_id = r.promocion_id
         WHERE r.product_id = x.product_id AND r.factor = x.factor AND r.tipo = 'precio_2x1' AND r.activa
           AND r.precio > 0 AND r.lleva >= 2 AND v_hoy BETWEEN r.inicio AND r.fin
           AND of.publicada AND NOT coalesce(of.exclusiva, false) AND of.nivel_minimo IS NULL
           AND v_hoy BETWEEN of.inicio AND of.fin
         ORDER BY r.precio, of.branch_ids NULLS FIRST LIMIT 1) o ON true);
END $function$;

-- ¿La ficha espera a que la sucursal confirme de quién es? Todavía no hay
-- fichas así: el registro completo reemplaza esta función por la de verdad.
CREATE FUNCTION public.cliente_por_confirmar(p_customer_id bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$ SELECT false $function$;
REVOKE EXECUTE ON FUNCTION public.cliente_por_confirmar(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_por_confirmar(bigint) TO authenticated, service_role;

-- ── La ficha del comprador, al pagar ───────────────────────────────────────
-- Nunca lanza: hay un pago recibido y la reserva tiene que nacer.
--  1 DUI en una ficha → ésa (repetido: la del mismo teléfono; si no, la más vieja)
--  2 nombre igual a UNA ficha sin documento, y es la única con ese teléfono →
--    ésa, SIN escribirle el DUI
--  3 otro choque de nombre → ficha aparte, «por revisar» antes de que llegue
--  4 sin choque → ficha nueva, y su alta en la caja se pide en el momento
CREATE FUNCTION public.invitado_ficha(p_id bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  i public.app_reservas_invitado;
  c public.customers;
  v_nombre text; v_clave text; v_dui text; v_tel text;
  v_id bigint; v_n integer; v_por text; v_nota text; v_ids bigint[];
BEGIN
  SELECT * INTO i FROM public.app_reservas_invitado WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF i.customer_id IS NOT NULL THEN RETURN public.cliente_vigente(i.customer_id); END IF;

  v_nombre := upper(regexp_replace(btrim(coalesce(i.nombres, '') || ' ' || coalesce(i.apellidos, '')), '\s+', ' ', 'g'));
  v_clave  := lower(translate(v_nombre, 'ÁÉÍÓÚÜÑáéíóúüñ', 'aeiouunaeiouun'));
  v_dui    := left(i.documento, 8) || '-' || right(i.documento, 1);
  v_tel    := left(i.telefono, 4) || '-' || right(i.telefono, 4);
  -- Dos pagos del mismo nombre a la vez no crean dos fichas.
  PERFORM pg_advisory_xact_lock(hashtextextended('invitado_ficha:' || v_clave, 0));

  -- 1 · el DUI
  SELECT x.id, count(*) OVER () INTO v_id, v_n
    FROM (SELECT DISTINCT public.cliente_vigente(cu.id) AS id FROM public.customers cu
           WHERE regexp_replace(coalesce(cu.dui, ''), '\D', '', 'g') = i.documento AND cu.anonimizada_at IS NULL) d
    JOIN public.customers x ON x.id = d.id AND x.anonimizada_at IS NULL AND NOT public.cliente_por_confirmar(x.id)
   ORDER BY (x.deshabilitada_at IS NOT NULL),
            (i.telefono IN (right(regexp_replace(coalesce(x.phone, ''), '\D', '', 'g'), 8),
                            right(regexp_replace(coalesce(x.telefono2, ''), '\D', '', 'g'), 8))) DESC, x.id
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    v_por := 'dui';
    IF v_n > 1 THEN v_nota := format('Ese DUI está en %s fichas.', v_n); END IF;
  ELSE
    SELECT array_agg(DISTINCT public.cliente_vigente(cu.id)) INTO v_ids FROM public.customers cu
     WHERE cu.search_name = v_clave OR upper(btrim(cu.name)) = v_nombre;
    -- 2 · una sola ficha con ese nombre, sin documento, y dueña única del teléfono
    IF cardinality(v_ids) = 1 THEN
      SELECT * INTO c FROM public.customers WHERE id = v_ids[1];
      IF coalesce(c.dui, '') = '' AND coalesce(c.nit, '') = '' AND coalesce(c.pasaporte, '') = ''
         AND c.anonimizada_at IS NULL AND c.deshabilitada_at IS NULL
         AND NOT public.es_cliente_mostrador(c.name, c.erp_id)
         AND NOT public.cliente_por_confirmar(c.id)
         AND public.telefono_identifica(i.telefono)
         AND (SELECT array_agg(t.id) FROM public.customers t
               WHERE t.fusionada_en_id IS NULL AND t.anonimizada_at IS NULL
                 AND i.telefono IN (right(regexp_replace(coalesce(t.phone, ''), '\D', '', 'g'), 8),
                                    right(regexp_replace(coalesce(t.telefono2, ''), '\D', '', 'g'), 8))) = ARRAY[c.id] THEN
        v_id := c.id; v_por := 'telefono';
      END IF;
    END IF;
  END IF;

  -- 3 y 4 · ficha nueva
  IF v_id IS NULL THEN
    IF v_ids IS NULL THEN
      BEGIN
        INSERT INTO public.customers (name, dui, phone, categoria, notes)
        VALUES (v_nombre, v_dui, v_tel, 'Consumidor', 'Compra sin cuenta en la app') RETURNING id INTO v_id;
        INSERT INTO public.clientes_alta_erp (customer_id, permitir_crear) VALUES (v_id, true);
        v_por := 'nueva';
      EXCEPTION WHEN unique_violation THEN v_id := NULL;
      END;
    END IF;
    IF v_id IS NULL THEN
      -- El nombre es único en la base: la ficha lleva el pedido hasta que la
      -- sucursal diga si es la misma persona (fusionar) o cómo se llama.
      INSERT INTO public.customers (name, dui, phone, categoria, notes)
      VALUES (v_nombre || ' (' || i.pedido || ')', v_dui, v_tel, 'Consumidor', 'Compra sin cuenta en la app')
      RETURNING id INTO v_id;
      v_por := 'por_revisar';
      v_nota := 'Falta confirmar el nombre del cliente';
      INSERT INTO public.clientes_alta_erp (customer_id, estado, permitir_crear, ultimo_error)
      VALUES (v_id, 'revisar', true,
              format('Falta confirmar el nombre del cliente. Ya hay una ficha llamada %s. Si es la misma persona, únelas; si no, corrige el nombre con los dos apellidos. Pedido %s.', v_nombre, i.pedido));
    END IF;
  END IF;

  UPDATE public.app_reservas_invitado SET customer_id = v_id, ficha_por = v_por, ficha_nota = v_nota WHERE id = i.id;
  INSERT INTO public.audit_logs (action, target_id, details, branch_id, source)
  VALUES ('COMPRA_SIN_CUENTA_FICHA', v_id::text,
          jsonb_build_object('pedido', i.pedido, 'por', v_por, 'nota', v_nota), i.branch_id, 'SYSTEM');

  -- El alta en la caja, ya: sale recién cuando esta transacción se confirma.
  -- Sin el secreto (entorno de pruebas) no se llama. Si falla, la hace el cron.
  IF v_por <> 'por_revisar' AND EXISTS (SELECT 1 FROM public.customers cu WHERE cu.id = v_id AND public.cliente_necesita_alta_erp(cu)) THEN
    BEGIN
      PERFORM net.http_post(
        url := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/alta-cliente-erp',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || s.decrypted_secret),
        body := jsonb_build_object('customer_id', v_id), timeout_milliseconds := 150000)
        FROM vault.decrypted_secrets s WHERE s.name = 'fiscal_invoke_secret';
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'invitado_ficha: alta no pedida: %', SQLERRM;
    END;
  END IF;
  RETURN v_id;
END $function$;

-- ── Crear la reserva (sin pagar) ───────────────────────────────────────────
-- La clave se busca ANTES de validar. Un rechazo anula la clave en la misma
-- transacción: «rechazada» quiere decir que esa clave ya no puede crear nada.
CREATE FUNCTION public.invitado_reserva_crear(p jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_clave text := p ->> 'clave_envio';
  v_h text := encode(sha256(convert_to(coalesce(p ->> 'clave_envio', ''), 'UTF8')), 'hex');
  i public.app_reservas_invitado;
  v_motivo text; v_msg text; v_aviso text;
  v_doc text := p ->> 'documento'; v_tel text := p ->> 'telefono';
  v_nom text := btrim(regexp_replace(coalesce(p ->> 'nombres', ''), '\s+', ' ', 'g'));
  v_ape text := btrim(regexp_replace(coalesce(p ->> 'apellidos', ''), '\s+', ' ', 'g'));
  v_nombre text; v_clave_nom text;
  v_branch bigint := (p ->> 'branch_id')::bigint;
  v_ids integer[]; v_total numeric; v_falta text; v_filas jsonb; v_items json; v_renglones int; v_ok int;
  v_sal text; v_token text; v_pedido text; v_pago bigint; v_ident text;
  ABC constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_az bytea;
BEGIN
  IF v_clave IS NULL OR length(v_clave) NOT BETWEEN 16 AND 120 THEN
    RETURN json_build_object('estado', 'rechazada', 'motivo', 'datos', 'mensaje', 'Vuelve a intentarlo.');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invitado:' || v_h, 0));
  SELECT * INTO i FROM public.app_reservas_invitado WHERE clave_huella = v_h;
  IF FOUND THEN
    IF i.anulada_at IS NOT NULL THEN
      RETURN json_build_object('estado', 'rechazada', 'motivo', 'clave_anulada', 'mensaje', 'No se creó la reserva. Vuelve a intentarlo.');
    END IF;
    RETURN json_build_object('estado', 'anterior', 'id', i.id, 'token', encode(sha256(convert_to(i.sal || v_clave, 'UTF8')), 'hex'), 'pedido', i.pedido, 'total', i.total);
  END IF;

  <<validar>>
  BEGIN
    v_motivo := 'cerrado'; v_msg := 'La compra sin cuenta no está disponible ahora. Puedes registrarte o comprar en la sucursal.';
    EXIT validar WHEN NOT coalesce((SELECT a.invitado_activo FROM public.app_ajustes a LIMIT 1), false) OR NOT coalesce((p ->> 'pago_listo')::boolean, false);

    v_motivo := 'terminos'; v_msg := 'Lee y acepta las condiciones de la reserva para continuar.';
    EXIT validar WHEN (p ->> 'acepta_terminos')::boolean IS NOT TRUE;

    v_motivo := 'datos'; v_msg := 'Escribe tus nombres y apellidos, como salen en tu DUI.';
    EXIT validar WHEN length(v_nom) NOT BETWEEN 2 AND 60 OR length(v_ape) NOT BETWEEN 2 AND 60
      OR (v_nom || v_ape) ~ '[0-9<>{}()]';
    v_msg := 'Revisa tu DUI.';
    EXIT validar WHEN v_doc IS NULL OR v_doc !~ '^\d{9}$' OR NOT public.es_dui_valido(v_doc);
    v_msg := 'Revisa tu teléfono.';
    EXIT validar WHEN v_tel IS NULL OR v_tel !~ '^[267]\d{7}$';

    v_motivo := 'sucursal'; v_msg := 'Elige la sucursal donde vas a retirar.';
    EXIT validar WHEN NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = v_branch AND b.type = 'FARMACIA');

    v_motivo := 'intentos'; v_msg := 'No podemos hacer otra reserva ahora. Si tienes una sin pagar, págala; si no, intenta más tarde o compra en cualquier sucursal.';
    EXIT validar WHEN (SELECT count(*) FROM public.app_reservas_invitado x
                        WHERE x.anulada_at IS NULL AND x.vencida_at IS NULL AND x.pagada_at IS NULL
                          AND x.created_at > now() - interval '40 minutes' AND (x.documento = v_doc OR x.telefono = v_tel)) >= 3;
    EXIT validar WHEN p ->> 'origen' IS NOT NULL AND (SELECT count(*) FROM public.app_reservas_invitado x
                        WHERE x.origen_huella = p ->> 'origen' AND x.created_at > now() - interval '15 minutes') >= 20;

    -- El carrito, con el precio y la existencia de AHORA.
    v_motivo := 'datos'; v_msg := 'Revisa tu carrito.';
    EXIT validar WHEN jsonb_typeof(p -> 'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'items') NOT BETWEEN 1 AND 20;
    EXIT validar WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(p -> 'items') e
                               WHERE coalesce(e ->> 'id', '') !~ '^\d{1,9}$' OR coalesce(e ->> 'factor', '1') !~ '^\d{1,6}$'
                                  OR coalesce(e ->> 'cantidad', '') !~ '^\d{1,3}$' OR (e ->> 'cantidad')::int < 1);
    SELECT array_agg(DISTINCT (e ->> 'id')::int) INTO v_ids FROM jsonb_array_elements(p -> 'items') e;

    v_motivo := 'receta'; v_msg := 'Tu carrito lleva un producto bajo receta. Regístrate para reservarlo.';
    EXIT validar WHEN cardinality(public.app_productos_bajo_receta(v_ids)) > 0;

    WITH pide AS (
      SELECT (e ->> 'id')::int AS id, greatest(coalesce((e ->> 'factor')::int, 1), 1) AS factor, sum((e ->> 'cantidad')::int)::int AS cantidad
        FROM jsonb_array_elements(p -> 'items') e GROUP BY 1, 2),
    con AS (
      SELECT q.*, pr.nombre, x.tipo, x.regular, x.precio_publico, coalesce(x.lleva, 1) AS lleva
        FROM pide q
        LEFT JOIN public.products pr ON pr.id = q.id AND pr.activo IS DISTINCT FROM false AND NOT coalesce(pr.oculto_en_ventas, false)
               AND NOT EXISTS (SELECT 1 FROM public.app_catalogo_ocultos o WHERE o.product_id = pr.id)
        LEFT JOIN json_to_recordset(public.app_precios_invitado(v_ids))
               AS x(product_id int, factor int, tipo text, regular numeric, precio_publico numeric, lleva int, vendible boolean)
               ON x.product_id = q.id AND x.factor = q.factor AND x.vendible),
    hay AS (SELECT d.product_id, d.disponibles FROM json_to_recordset(public.app_existencias_netas(v_ids))
              AS d(product_id int, branch_id bigint, disponibles numeric) WHERE d.branch_id = v_branch),
    usa AS (SELECT c.id, min(c.nombre) AS nombre, sum(c.cantidad * c.factor * c.lleva) AS unidades FROM con c GROUP BY 1)
    SELECT count(*), count(*) FILTER (WHERE c.nombre IS NOT NULL AND c.precio_publico > 0),
           round(sum(c.precio_publico * c.cantidad), 2),
           (SELECT min(u.nombre) FROM usa u LEFT JOIN hay h ON h.product_id = u.id WHERE coalesce(h.disponibles, 0) < u.unidades),
           jsonb_agg(jsonb_build_object('branch_id', v_branch, 'producto_id', c.id,
             'producto_nombre', left(c.nombre || coalesce(' · ' || c.tipo, '')
                                     || CASE WHEN c.lleva > 1 THEN format(' · %sx1: entregar %s por cada una', c.lleva, c.lleva) ELSE '' END, 200),
             'cantidad', c.cantidad, 'factor', c.factor, 'lleva', c.lleva, 'precio_unitario', c.precio_publico, 'precio_normal', c.regular,
             'terminos_version', p ->> 'terminos_version', 'documento', 'consumidor_final', 'entrega', 'retiro', 'costo_envio', 0) ORDER BY c.id, c.factor)
      INTO v_renglones, v_ok, v_total, v_falta, v_filas FROM con c;

    v_motivo := 'precio'; v_msg := 'Un producto de tu carrito ya no está disponible sin cuenta. Quítalo e intenta de nuevo.';
    EXIT validar WHEN v_ok < v_renglones;
    v_msg := 'Los precios de tu carrito cambiaron. Revísalo antes de pagar.';
    EXIT validar WHEN coalesce(p ->> 'total_esperado', '') !~ '^\d{1,6}(\.\d+)?$' OR abs((p ->> 'total_esperado')::numeric - v_total) >= 0.005;
    v_motivo := 'existencia'; v_msg := format('Esa sucursal no tiene suficiente de %s. Elige otra o cambia la cantidad.', v_falta);
    EXIT validar WHEN v_falta IS NOT NULL;

    -- Nombre repetido: se pide completo UNA vez, sin decir que ya existe
    -- alguien. Sólo a quien escribió un apellido: con dos ya está completo.
    v_nombre := upper(v_nom || ' ' || v_ape);
    v_clave_nom := lower(translate(v_nombre, 'ÁÉÍÓÚÜÑáéíóúüñ', 'aeiouunaeiouun'));
    IF position(' ' IN v_ape) = 0
       AND EXISTS (SELECT 1 FROM public.customers c WHERE upper(btrim(c.name)) = v_nombre OR c.search_name = v_clave_nom) THEN
      v_aviso := encode(sha256(convert_to(v_doc || '|' || v_clave_nom, 'UTF8')), 'hex');
      v_motivo := 'nombre'; v_msg := 'Escribe tu nombre completo, como sale en tu DUI, con tu segundo apellido.';
      EXIT validar WHEN NOT EXISTS (SELECT 1 FROM public.app_reservas_invitado x WHERE x.aviso_huella = v_aviso);
    END IF;

    -- Datos retirados: de último y con el mismo motivo y texto del tope de
    -- intentos, para que nadie pueda saber que esa persona pidió retirarlos.
    v_motivo := 'intentos'; v_msg := 'No podemos hacer otra reserva ahora. Si tienes una sin pagar, págala; si no, intenta más tarde o compra en cualquier sucursal.';
    EXIT validar WHEN EXISTS (SELECT 1 FROM public.clientes_anonimizados_huellas h
                                JOIN public.clientes_anonimizados a ON a.id = h.anonimizacion_id AND a.reactivada_at IS NULL
                               WHERE h.tipo = 'documento' AND h.huella = public.datos_huella('documento', v_doc));
    v_motivo := NULL;
  END validar;

  IF v_motivo IS NOT NULL THEN
    INSERT INTO public.app_reservas_invitado (clave_huella, anulada_at, aviso_huella, origen_huella)
    VALUES (v_h, now(), CASE WHEN v_motivo = 'nombre' THEN v_aviso END, p ->> 'origen');
    RETURN json_build_object('estado', 'rechazada', 'motivo', v_motivo, 'mensaje', v_msg);
  END IF;

  v_sal := encode(gen_random_bytes(32), 'hex');
  v_token := encode(sha256(convert_to(v_sal || v_clave, 'UTF8')), 'hex');
  LOOP
    v_az := gen_random_bytes(6);
    SELECT 'P-' || string_agg(substr(ABC, get_byte(v_az, n) % length(ABC) + 1, 1), '' ORDER BY n) INTO v_pedido FROM generate_series(0, 5) n;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.app_reservas_pagos g WHERE g.pedido = v_pedido)
          AND NOT EXISTS (SELECT 1 FROM public.app_reservas g WHERE g.pedido = v_pedido);
  END LOOP;
  v_ident := v_pedido || '-' || encode(gen_random_bytes(5), 'hex');
  INSERT INTO public.app_reservas_pagos (pedido, identificador, monto, borrador)
  VALUES (v_pedido, v_ident, v_total, v_filas) RETURNING id INTO v_pago;
  INSERT INTO public.app_reservas_invitado (clave_huella, token_huella, sal, origen_huella, pedido, pago_id, branch_id, total,
      terminos_version, nombres, apellidos, documento, telefono)
  VALUES (v_h, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), v_sal, p ->> 'origen', v_pedido, v_pago, v_branch, v_total,
      p ->> 'terminos_version', upper(v_nom), upper(v_ape), v_doc, v_tel) RETURNING id INTO i.id;
  RETURN json_build_object('estado', 'creada', 'id', i.id, 'token', v_token, 'pedido', v_pedido, 'total', v_total);
END $function$;

-- ── ¿En qué quedó esa clave? No crea; si no existe, la ANULA ───────────────
CREATE FUNCTION public.invitado_envio_consultar(p_clave text, p_origen text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_h text := encode(sha256(convert_to(coalesce(p_clave, ''), 'UTF8')), 'hex');
  i public.app_reservas_invitado;
BEGIN
  IF length(coalesce(p_clave, '')) NOT BETWEEN 16 AND 120 THEN RETURN json_build_object('existe', false); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invitado:' || v_h, 0));
  SELECT * INTO i FROM public.app_reservas_invitado WHERE clave_huella = v_h;
  IF NOT FOUND THEN
    INSERT INTO public.app_reservas_invitado (clave_huella, anulada_at, origen_huella) VALUES (v_h, now(), p_origen);
    RETURN json_build_object('existe', false);
  END IF;
  IF i.anulada_at IS NOT NULL THEN RETURN json_build_object('existe', false); END IF;
  RETURN json_build_object('existe', true, 'id', i.id, 'token', encode(sha256(convert_to(i.sal || p_clave, 'UTF8')), 'hex'), 'pedido', i.pedido);
END $function$;

-- ── Leer con el token. `pago` es para el servidor; a la app no va entero ───
CREATE FUNCTION public.invitado_reserva_leer(p_token text DEFAULT NULL, p_id bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  i public.app_reservas_invitado; g public.app_reservas_pagos;
  v_estado text; v_vence timestamptz;
BEGIN
  IF p_id IS NOT NULL THEN SELECT * INTO i FROM public.app_reservas_invitado WHERE id = p_id AND anulada_at IS NULL;
  ELSE SELECT * INTO i FROM public.app_reservas_invitado
        WHERE token_huella = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex'); END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO g FROM public.app_reservas_pagos WHERE id = i.pago_id;
  -- Pagada manda sobre vencida: un pago que llegó tarde vale.
  IF g.borrador_creado_at IS NOT NULL THEN
    SELECT CASE WHEN bool_or(r.estado IN ('en_revision', 'pendiente')) THEN 'pagada'
                WHEN bool_or(r.estado = 'lista') THEN 'lista'
                WHEN bool_or(r.estado = 'retirada') THEN 'retirada'
                WHEN bool_or(r.estado = 'vencida') THEN 'vencida' ELSE 'cancelada' END,
           min(r.vence_at) FILTER (WHERE r.estado = 'lista')
      INTO v_estado, v_vence FROM public.app_reservas r WHERE r.id = ANY (g.reservas_ids);
  ELSE
    v_estado := CASE WHEN i.vencida_at IS NOT NULL THEN 'vencida' ELSE 'por_pagar' END;
  END IF;
  RETURN json_build_object('id', i.id, 'estado', v_estado, 'pedido', i.pedido,
    'codigo', CASE WHEN g.borrador_creado_at IS NOT NULL THEN i.pedido END,
    'branch_id', i.branch_id, 'sala', (SELECT b.name FROM public.branches b WHERE b.id = i.branch_id),
    'productos', (SELECT json_agg(json_build_object('nombre', e ->> 'producto_nombre', 'cantidad', (e ->> 'cantidad')::int)) FROM jsonb_array_elements(g.borrador) e),
    'total', i.total, 'vence_at', v_vence,
    'pago', json_build_object('identificador', g.identificador, 'codigo', g.enlace_codigo, 'url', g.enlace_url, 'prueba', g.enlace_prueba,
      'minutos', floor(extract(epoch FROM now() - coalesce(i.enlace_tomado_at, i.created_at)) / 60),
      'items', (SELECT json_agg(json_build_object('nombre', e ->> 'producto_nombre', 'precio', (e ->> 'precio_unitario')::numeric, 'cantidad', (e ->> 'cantidad')::int)) FROM jsonb_array_elements(g.borrador) e)));
END $function$;

-- El candado del enlace: gana uno, y sólo mientras no haya enlace guardado. Se
-- suelta solo al minuto (quien lo tomó se cortó). A los 30 min de la compra ya
-- no se crea ninguno.
CREATE FUNCTION public.invitado_enlace_tomar(p_id bigint)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH t AS (
    UPDATE public.app_reservas_invitado i SET enlace_tomado_at = now()
     WHERE i.id = p_id AND i.vencida_at IS NULL AND i.created_at > now() - interval '30 minutes'
       AND (i.enlace_tomado_at IS NULL OR i.enlace_tomado_at < now() - interval '60 seconds')
       AND EXISTS (SELECT 1 FROM public.app_reservas_pagos g WHERE g.id = i.pago_id AND g.enlace_url IS NULL AND g.estado = 'creado')
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM t);
$function$;

-- Vencer una sin pagar. Con enlace, SÓLO si el cobro contestó que no está
-- pagada (`p_no_pagada`); sin enlace nadie pudo pagarla.
CREATE FUNCTION public.invitado_vencer(p_id bigint, p_no_pagada boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH v AS (
    UPDATE public.app_reservas_invitado i SET vencida_at = now()
     WHERE i.id = p_id AND i.vencida_at IS NULL AND i.pagada_at IS NULL
       AND coalesce(i.enlace_tomado_at, i.created_at) < now() - interval '35 minutes'
       AND EXISTS (SELECT 1 FROM public.app_reservas_pagos g
                    WHERE g.id = i.pago_id AND g.estado = 'creado' AND g.borrador_creado_at IS NULL
                      AND (g.enlace_url IS NULL OR p_no_pagada))
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM v);
$function$;

-- `invitado_revisar` es pública: se queda con las que nadie preguntó en el
-- último minuto, así repetirla no le hace más preguntas al cobro.
CREATE FUNCTION public.invitado_preguntar_tomar(p_refs text[])
 RETURNS json
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH toma AS (
    UPDATE public.app_reservas_invitado i SET preguntado_at = now()
      FROM public.app_reservas_pagos g
     WHERE g.id = i.pago_id AND g.identificador = ANY (p_refs[1:10])
       AND i.anulada_at IS NULL AND i.vencida_at IS NULL AND i.pagada_at IS NULL
       AND (i.preguntado_at IS NULL OR i.preguntado_at < now() - interval '1 minute')
    RETURNING i.id)
  SELECT coalesce(json_agg(id), '[]'::json) FROM toma;
$function$;
REVOKE EXECUTE ON FUNCTION public.invitado_preguntar_tomar(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invitado_preguntar_tomar(text[]) TO service_role;

-- Ninguna queda abierta para siempre, aunque nadie vuelva a la app. Cron
-- propio (`invitado-pagos-revisar-15min`). Sin nada pendiente sale sin
-- preguntar. Lo pendiente se lo pasa a `app-clientes`, que le pregunta al
-- cobro y confirma o vence según la respuesta; sin respuesta sigue abierta y se
-- vuelve a preguntar. A las 2 horas sin saberlo, avisa a administración.
CREATE FUNCTION public.invitado_pagos_revisar()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_refs text[]; f record; v_dest uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.app_reservas_invitado WHERE anulada_at IS NULL AND vencida_at IS NULL AND pagada_at IS NULL
                    AND created_at < now() - interval '35 minutes') THEN RETURN 0; END IF;

  PERFORM public.invitado_vencer(i.id)
     FROM public.app_reservas_invitado i JOIN public.app_reservas_pagos g ON g.id = i.pago_id
    WHERE i.anulada_at IS NULL AND i.vencida_at IS NULL AND i.pagada_at IS NULL AND g.enlace_url IS NULL
      AND i.created_at < now() - interval '35 minutes';

  -- Pasado un día sin respuesta se pregunta cada 6 horas, no cada 15 minutos.
  WITH toca AS (
    SELECT i.id, g.identificador
      FROM public.app_reservas_invitado i JOIN public.app_reservas_pagos g ON g.id = i.pago_id
     WHERE i.anulada_at IS NULL AND i.vencida_at IS NULL AND i.pagada_at IS NULL AND g.enlace_url IS NOT NULL
       AND coalesce(i.enlace_tomado_at, i.created_at) < now() - interval '35 minutes'
       AND (i.revisado_at IS NULL OR i.revisado_at < now() - CASE WHEN i.created_at < now() - interval '1 day'
                                                                  THEN interval '6 hours' ELSE interval '10 minutes' END)
     ORDER BY i.revisado_at NULLS FIRST, i.created_at LIMIT 10 FOR UPDATE OF i SKIP LOCKED),
  marca AS (UPDATE public.app_reservas_invitado i SET revisado_at = now() FROM toca t WHERE i.id = t.id)
  SELECT array_agg(t.identificador) INTO v_refs FROM toca t;

  -- El entorno de pruebas no llama a producción (allá falta este secreto).
  IF v_refs IS NOT NULL AND EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'fiscal_invoke_secret') THEN
    PERFORM net.http_post(
      url := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/app-clientes',
      headers := '{"Content-Type": "application/json"}'::jsonb,
      body := jsonb_build_object('accion', 'invitado_revisar', 'refs', to_jsonb(v_refs)), timeout_milliseconds := 150000);
  END IF;

  FOR f IN SELECT i.id, i.pedido, i.total, i.branch_id
             FROM public.app_reservas_invitado i JOIN public.app_reservas_pagos g ON g.id = i.pago_id
            WHERE i.anulada_at IS NULL AND i.vencida_at IS NULL AND i.pagada_at IS NULL AND i.avisado_at IS NULL AND g.enlace_url IS NOT NULL
              AND coalesce(i.enlace_tomado_at, i.created_at) < now() - interval '2 hours'
            ORDER BY i.id LIMIT 20
  LOOP
    v_dest := coalesce(v_dest, (SELECT array_agg(e.id) FROM public.employees e WHERE e.status = 'ACTIVO' AND public.rango_de_empleado(e.id) >= 3));
    IF v_dest IS NOT NULL THEN
      PERFORM public.notify_employees(v_dest, 'PAGO_EN_LINEA_SIN_CONFIRMAR', 'Pago en línea sin confirmar',
        format('No se ha podido confirmar si el pedido %s, de $%s, está pagado. Revísalo en la página de pagos en línea antes de darle una respuesta al cliente.',
               f.pedido, to_char(f.total, 'FM999990.00')),
        '/reservas', jsonb_build_object('check_key', 'invitado-sin-confirmar:' || f.id), true, NULL);
      UPDATE public.app_reservas_invitado SET avisado_at = now() WHERE id = f.id;
      INSERT INTO public.audit_logs (action, target_id, details, branch_id, source)
      VALUES ('COMPRA_SIN_CUENTA_PAGO_SIN_CONFIRMAR', f.pedido, jsonb_build_object('total', f.total), f.branch_id, 'SYSTEM');
    END IF;
  END LOOP;
  RETURN coalesce(cardinality(v_refs), 0);
END $function$;

-- ── Pasar las compras a la cuenta con que entró. Sólo con sus tokens ───────
CREATE FUNCTION public.invitado_ligar(p_customer bigint, p_tokens text[])
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  i public.app_reservas_invitado; v_token text; v_hechos text[] := '{}';
  v_c bigint := public.cliente_vigente(p_customer);
  v_dui text := (SELECT regexp_replace(coalesce(cu.dui, ''), '\D', '', 'g') FROM public.customers cu WHERE cu.id = v_c);
BEGIN
  IF v_c IS NULL THEN RETURN v_hechos; END IF;
  FOR v_token IN SELECT DISTINCT t FROM unnest(p_tokens[1:20]) t ORDER BY t
  LOOP
    SELECT x.* INTO i FROM public.app_reservas_invitado x
     WHERE x.token_huella = encode(sha256(convert_to(v_token, 'UTF8')), 'hex') FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    IF i.customer_id IS NOT NULL AND public.cliente_vigente(i.customer_id) = v_c THEN
      v_hechos := v_hechos || v_token;
      CONTINUE;
    END IF;
    -- El token Y el mismo DUI: en un teléfono compartido, quien entra a su
    -- cuenta no se queda con la compra de otra persona.
    CONTINUE WHEN length(coalesce(v_dui, '')) <> 9 OR i.documento IS DISTINCT FROM v_dui;
    IF i.customer_id IS NULL THEN
      UPDATE public.app_reservas_invitado SET customer_id = v_c, ficha_por = 'cuenta' WHERE id = i.id;
      v_hechos := v_hechos || v_token;
    -- Con una venta enviada a la caja, ya va a nombre de quien compró.
    ELSIF NOT EXISTS (SELECT 1 FROM public.app_reservas r WHERE r.pedido = i.pedido AND (r.preventa_id IS NOT NULL OR r.estado NOT IN ('pendiente', 'lista'))) THEN
      UPDATE public.app_reservas SET customer_id = v_c, updated_at = now() WHERE pedido = i.pedido;
      UPDATE public.app_reservas_pagos SET customer_id = v_c WHERE id = i.pago_id;
      UPDATE public.app_reservas_invitado SET customer_id = v_c, ficha_por = 'cuenta', ficha_nota = NULL WHERE id = i.id;
      INSERT INTO public.audit_logs (action, target_id, details, branch_id, source)
      VALUES ('COMPRA_SIN_CUENTA_LIGADA', i.pedido, jsonb_build_object('de', i.customer_id, 'a', v_c), i.branch_id, 'SYSTEM');
      v_hechos := v_hechos || v_token;
    END IF;
  END LOOP;
  RETURN v_hechos;
END $function$;

-- Lo que la sucursal ve de una compra sin cuenta (lo usa `reservas_de_sucursal`).
CREATE FUNCTION public.compra_sin_cuenta_de(p_pedido text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_build_object('nombre', nullif(btrim(coalesce(i.nombres, '') || ' ' || coalesce(i.apellidos, '')), ''), 'telefono', i.telefono,
           'falta_confirmar', i.ficha_por = 'por_revisar' AND EXISTS (SELECT 1 FROM public.clientes_alta_erp a
                                WHERE a.customer_id = i.customer_id AND a.estado = 'revisar'),
           'customer_id', i.customer_id, 'nota', i.ficha_nota)
    FROM public.app_reservas_invitado i WHERE i.pedido = p_pedido AND i.ficha_por IS DISTINCT FROM 'cuenta';
$function$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app_precios_invitado(integer[])', 'invitado_ficha(bigint)', 'invitado_reserva_crear(jsonb)',
    'invitado_envio_consultar(text,text)', 'invitado_reserva_leer(text,bigint)', 'invitado_enlace_tomar(bigint)', 'invitado_vencer(bigint,boolean)',
    'invitado_pagos_revisar()', 'invitado_ligar(bigint,text[])', 'compra_sin_cuenta_de(text)'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $g$;

-- == Funciones que ya existían, desde su definición viva ==

CREATE OR REPLACE FUNCTION public.app_pedido_de_borrador(p_pago_id bigint)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  p public.app_reservas_pagos;
  v_ids bigint[];
  v_cli bigint;
BEGIN
  SELECT * INTO p FROM public.app_reservas_pagos WHERE id = p_pago_id FOR UPDATE;
  IF NOT FOUND OR p.borrador IS NULL OR jsonb_typeof(p.borrador) <> 'array' THEN
    RETURN json_build_object('ok', false, 'motivo', 'sin_borrador');
  END IF;
  IF p.borrador_creado_at IS NOT NULL THEN
    RETURN json_build_object('ok', true, 'ya', true, 'pedido', p.pedido, 'reservas', p.reservas_ids);
  END IF;
  -- Compra sin cuenta: el borrador viaja sin cliente y su ficha se resuelve
  -- ahora, que ya hay un pago.
  SELECT public.invitado_ficha(i.id) INTO v_cli FROM public.app_reservas_invitado i WHERE i.pago_id = p.id;
  WITH nuevas AS (
    INSERT INTO public.app_reservas (customer_id, branch_id, producto_id, producto_nombre, cantidad, factor, lleva,
        precio_unitario, precio_normal, terminos_version, lista_precio, documento, datos_fiscales,
        entrega, direccion_entrega, pedido, costo_envio)
    SELECT coalesce(b.customer_id, v_cli), b.branch_id, b.producto_id, b.producto_nombre, b.cantidad, coalesce(b.factor, 1), coalesce(b.lleva, 1),
        b.precio_unitario, b.precio_normal, b.terminos_version, b.lista_precio, coalesce(b.documento, 'consumidor_final'), b.datos_fiscales,
        coalesce(b.entrega, 'retiro'), b.direccion_entrega, p.pedido, coalesce(b.costo_envio, 0)
      FROM jsonb_populate_recordset(NULL::public.app_reservas, p.borrador) b
    RETURNING id
  )
  SELECT array_agg(id ORDER BY id) INTO v_ids FROM nuevas;
  UPDATE public.app_reservas_pagos SET borrador_creado_at = now(), reservas_ids = v_ids,
         customer_id = coalesce(customer_id, v_cli) WHERE id = p.id;
  UPDATE public.app_reservas_invitado SET pagada_at = now() WHERE pago_id = p.id;
  RETURN json_build_object('ok', true, 'pedido', p.pedido, 'reservas', v_ids);
END;
$function$;

CREATE OR REPLACE FUNCTION public.app_cliente_preregistros_purgar()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.app_cliente_preregistros
   WHERE id IN (
     SELECT id FROM public.app_cliente_preregistros
      WHERE (estado = 'pendiente'  AND created_at < now() - interval '60 days')
         OR (estado = 'descartado' AND coalesce(resuelto_at, created_at) < now() - interval '60 days')
      LIMIT 2000);
  GET DIAGNOSTICS n = ROW_COUNT;
  -- Compras sin cuenta: a los 30 días se borran los datos de quien no pagó, y
  -- los de quien pidió retirar los suyos. Quedan la huella y el pedido.
  UPDATE public.app_reservas_invitado i
     SET nombres = NULL, apellidos = NULL, documento = NULL, telefono = NULL, origen_huella = NULL, datos_borrados_at = now()
   WHERE i.datos_borrados_at IS NULL AND i.anulada_at IS NULL
     AND ((i.vencida_at IS NOT NULL AND i.pagada_at IS NULL AND i.created_at < now() - interval '30 days')
          OR EXISTS (SELECT 1 FROM public.customers c WHERE c.id = i.customer_id AND c.anonimizada_at IS NOT NULL));
  DELETE FROM public.app_reservas_invitado WHERE anulada_at < now() - interval '60 days';
  RETURN n;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reservas_de_sucursal(p_branch_id bigint, p_abiertas boolean DEFAULT true)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_v2 boolean := public.reservas_v2_rige();
  v_ids integer[];
  v_netas json := '[]'::json;
BEGIN
  IF p_branch_id IS NULL THEN
    IF NOT (public.auth_can_edit_any(ARRAY['ofertas_clientes']) OR public.auth_reservas_en_todas('can_view')) THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
  ELSIF NOT (public.reserva_puede_manejar(p_branch_id) OR public.auth_reservas_en_todas('can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  -- La existencia de la sala sólo hace falta para lo que está LISTA.
  SELECT array_agg(DISTINCT r.producto_id::int) INTO v_ids
    FROM public.app_reservas r
   WHERE r.estado = 'lista' AND r.producto_id IS NOT NULL
     AND (p_branch_id IS NULL OR r.branch_id = p_branch_id);
  IF v_ids IS NOT NULL THEN
    v_netas := public.app_existencias_netas(v_ids);
  END IF;

  RETURN coalesce((
    SELECT json_agg(json_build_object(
      'id', r.id, 'estado', r.estado, 'origen', r.origen, 'pedido', r.pedido,
      'documento', r.documento, 'datos_fiscales', r.datos_fiscales,
      'branch_id', r.branch_id, 'sala', b.name,
      'cliente', c.name, 'telefono', c.phone,
      'tiene_app', EXISTS (SELECT 1 FROM public.app_cliente_sesiones s
                            WHERE s.customer_id = r.customer_id AND s.revocada_at IS NULL
                              AND s.push_token IS NOT NULL AND s.acepta_avisos),
      'producto_id', r.producto_id, 'producto', r.producto_nombre, 'cantidad', r.cantidad,
      'precio', r.precio_unitario, 'precio_normal', r.precio_normal,
      'lista_precio', r.lista_precio,
      'oferta', r.oferta_titulo, 'oferta_fin', r.oferta_fin,
      'creada', r.created_at, 'lista_at', r.lista_at, 'vence_at', r.vence_at,
      'avisado_via', r.avisado_via, 'avisado_at', r.avisado_at, 'cerrada_at', r.cerrada_at,
      'pago_estado', r.pago_estado, 'pago_metodo', r.pago_metodo, 'pago_prueba', r.pago_prueba, 'entrega', r.entrega,
      'direccion_entrega', r.direccion_entrega, 'costo_envio', r.costo_envio, 'anticipo', r.anticipo,
      'saldo_favor', r.saldo_favor, 'saldo_favor_vence', r.saldo_favor_vence, 'saldo_favor_origen', r.saldo_favor_origen,
      'saldo_favor_usado_at', r.saldo_favor_usado_at, 'devolucion_libre', r.devolucion_sin_autorizar IS NOT NULL, 'saldo_favor_devuelto_at', r.saldo_favor_devuelto_at,
      'vencida_motivo', r.vencida_motivo, 'pendiente_at', r.pendiente_at,
      'bajo_receta', r.bajo_receta, 'puede_revisar_receta', public.receta_app_puede_aprobar(r.branch_id),
      'receta_ruta', r.receta_ruta, 'receta_estado', r.receta_estado, 'receta_motivo', r.receta_motivo,
      'receta_subida_at', r.receta_subida_at, 'receta_fotos', r.receta_fotos,
      'receta_revisada_at', r.receta_revisada_at)::jsonb
      || jsonb_build_object(
      'preventa_id', pv.id, 'preventa_estado', pv.estado, 'preventa_ref', pv.externo_ref,
      'preventa_at', pv.enviada_at, 'preventa_por', pv.enviada_por, 'factura', si.correlativo, 'cobro_distinto', pv.cobro_distinto,
      'plazo_hasta', public.reserva_plazo_hasta(r),
      'horas_al_preparar', CASE WHEN r.estado = 'pendiente' THEN public.reserva_horas_al_preparar(r) END)
      || jsonb_build_object(
      'factor', r.factor, 'lleva', r.lleva, 'traslado_desde', r.traslado_desde, 'traslado_sala', bt.name,
      'traslado_estado', r.traslado_estado, 'traslado_nota', r.traslado_nota,
      'traslado_llegaron', r.traslado_llegaron, 'traslado_por_llegar', r.traslado_por_llegar,
      'ajuste_de', r.ajuste_de, 'prorrogada_at', r.prorrogada_at, 'prorroga', public.prorroga_de('reserva', r.id), 'saldo_favor_devuelto_monto', r.saldo_favor_devuelto_monto,
      'devolucion_pedida_at', r.devolucion_pedida_at, 'devolucion_pedida_motivo', r.devolucion_pedida_motivo,
      'devolucion_entregada_at', r.devolucion_entregada_at,
      'encargo', (SELECT jsonb_build_object('id', e.id, 'codigo', 'E-' || lpad(e.id::text, 6, '0'), 'estado', e.estado,
                                            'precio', e.precio_unitario, 'fecha', e.fecha_estimada, 'cantidad', e.cantidad)
                    FROM public.app_encargos e WHERE e.reserva_id = r.id ORDER BY e.id DESC LIMIT 1))
      || jsonb_build_object(
      'prorrogable', public.reserva_prorrogable(r),
      'nivel', pr.j, 'prioridad', coalesce((pr.j->>'prioridad')::boolean, false),
      'registrar_llamada', v_v2 AND r.estado IN ('pendiente', 'lista'),
      'avisos', CASE WHEN v_v2 THEN (SELECT jsonb_agg(jsonb_build_object('canal', l.canal, 'at', l.created_at, 'por_id', l.employee_id,
                                                        'por', em.name, 'por_nombres', em.first_names, 'por_apellidos', em.last_names, 'contesto', l.contesto, 'respuesta', l.respuesta) ORDER BY l.created_at DESC)
                                       FROM public.reserva_avisos_log l LEFT JOIN public.employees em ON em.id = l.employee_id
                                      WHERE l.reserva_id = r.id) END,
      'aviso_app', CASE WHEN v_v2 THEN (SELECT jsonb_build_object('at', a.created_at, 'leido_at', a.leido_at)
                                          FROM public.app_cliente_avisos a
                                         WHERE a.customer_id = r.customer_id AND a.tipo = 'reserva' AND a.ref = 'reserva-lista:' || r.id) END)
      || jsonb_build_object(
      'faltan_en_sala', cob.faltan, 'hay_en_sala', cob.hay,
      'compra_sin_cuenta', CASE WHEN r.pedido IS NOT NULL AND r.origen = 'app' THEN public.compra_sin_cuenta_de(r.pedido) END,
      'vendida_aparte', va.j,
      'responsable', CASE WHEN r.responsable_id IS NOT NULL THEN jsonb_build_object('id', er.id, 'name', er.name,
        'first_names', er.first_names, 'last_names', er.last_names, 'at', r.responsable_at) END)
      ORDER BY (r.estado = 'en_revision') DESC, (r.estado = 'pendiente') DESC,
               (r.estado = 'lista' AND coalesce(cob.faltan, 0) > 0) DESC, (r.estado = 'lista') DESC,
               coalesce((pr.j->>'prioridad')::boolean, false) DESC, r.created_at DESC)
      FROM public.app_reservas r
      JOIN public.customers c ON c.id = r.customer_id
      JOIN public.branches b ON b.id = r.branch_id
      LEFT JOIN public.branches bt ON bt.id = r.traslado_desde
      LEFT JOIN public.employees er ON er.id = r.responsable_id
      LEFT JOIN public.preventas pv ON pv.id = r.preventa_id
      LEFT JOIN public.sales_invoices si ON si.id = pv.sales_invoice_id
      LEFT JOIN LATERAL (SELECT CASE WHEN v_v2 AND r.estado IN ('en_revision', 'pendiente', 'lista')
                                     THEN public.reserva_prioridad(r.customer_id) END AS j) pr ON true
      -- Lo que la sala tiene para ESTA reserva lista: su existencia menos lo
      -- que ya cubren las listas anteriores del mismo producto. En unidades
      -- para restar, en la presentación de la reserva para decirlo.
      LEFT JOIN LATERAL (
        SELECT ceil(greatest(0, u.pide - greatest(0, u.existencia - u.antes)) / u.f)::int AS faltan,
               floor(greatest(0, u.existencia - u.antes) / u.f)::int AS hay
          FROM (SELECT r.cantidad * greatest(coalesce(r.factor, 1), 1) * r.lleva AS pide,
                       (greatest(coalesce(r.factor, 1), 1) * r.lleva)::numeric AS f,
                       coalesce((SELECT e.existencia FROM json_to_recordset(v_netas)
                                         AS e(product_id int, branch_id bigint, existencia numeric)
                                  WHERE e.product_id = r.producto_id AND e.branch_id = r.branch_id), 0) AS existencia,
                       (SELECT coalesce(sum(r2.cantidad * greatest(coalesce(r2.factor, 1), 1) * r2.lleva), 0)
                          FROM public.app_reservas r2
                         WHERE r2.estado = 'lista' AND r2.producto_id = r.producto_id AND r2.branch_id = r.branch_id
                           AND (coalesce(r2.lista_at, r2.created_at), r2.id) < (coalesce(r.lista_at, r.created_at), r.id)) AS antes) u
         WHERE r.estado = 'lista' AND r.producto_id IS NOT NULL) cob ON true
      -- ¿Ya se vendió en caja por fuera? Mismo cliente, misma sucursal, mismo
      -- producto, después de crear la reserva y sin preventa de por medio.
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object('invoice_id', sv.id, 'factura', sv.correlativo,
                 'at', (sv.fecha + sv.hora) AT TIME ZONE 'America/El_Salvador', 'total', sv.total) AS j
          FROM public.sales_invoices sv
         WHERE r.estado IN ('pendiente', 'lista') AND r.producto_id IS NOT NULL
           AND sv.customer_id = r.customer_id AND sv.branch_id = r.branch_id
           AND public.venta_valida(sv.estado)
           AND (sv.fecha + sv.hora) >= (r.created_at AT TIME ZONE 'America/El_Salvador')
           AND NOT EXISTS (SELECT 1 FROM public.preventas p2 WHERE p2.sales_invoice_id = sv.id)
           AND EXISTS (SELECT 1 FROM public.sales_invoice_items it
                        WHERE it.invoice_id = sv.id AND it.erp_product_id = r.producto_id)
         ORDER BY sv.fecha, sv.hora
         LIMIT 1) va ON true
     WHERE (p_branch_id IS NULL OR r.branch_id = p_branch_id)
       AND (CASE WHEN p_abiertas THEN r.estado IN ('en_revision', 'pendiente', 'lista')
                   OR (coalesce(r.saldo_favor, 0) > 0 AND r.saldo_favor_usado_at IS NULL
                       AND r.saldo_favor_devuelto_at IS NULL AND r.saldo_favor_vence >= v_hoy)
                   OR (r.devolucion_pedida_at IS NOT NULL AND r.saldo_favor_devuelto_at IS NOT NULL AND r.devolucion_movimiento IS NULL)
                 ELSE r.created_at > now() - interval '30 days' END)), '[]'::json);
END;
$function$;

CREATE OR REPLACE FUNCTION public.app_existencias_netas(p_ids integer[])
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  RETURN (
    WITH inv AS (
      SELECT DISTINCT ON (i.erp_sucursal_id, i.erp_product_id, i.lote, i.fecha_vencimiento,
                          lower(btrim(coalesce(i.presentacion, ''))), lower(coalesce(i.detalle, '')))
             m.branch_id, i.erp_product_id AS product_id, i.cantidad,
             upper(btrim(coalesce(i.presentacion, ''))) AS pres_key, i.detalle
        FROM public.inventory i
        JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id AND NOT m.es_bodega
       WHERE i.erp_product_id = ANY (p_ids) AND NOT coalesce(i.is_vencidos, false)
       ORDER BY i.erp_sucursal_id, i.erp_product_id, i.lote, i.fecha_vencimiento,
                lower(btrim(coalesce(i.presentacion, ''))), lower(coalesce(i.detalle, '')),
                i.cantidad DESC NULLS LAST, i.detalle
    ),
    existencia AS (
      SELECT inv.product_id, inv.branch_id,
             sum(inv.cantidad * coalesce(f.factor, nullif(substring(lower(coalesce(inv.detalle, '')) FROM 'x\s*(\d+)'), '')::int, 1)) AS unidades
        FROM inv
        LEFT JOIN public.v_product_factor f ON f.product_id = inv.product_id AND f.pres_key = inv.pres_key
       WHERE inv.cantidad > 0
       GROUP BY 1, 2
    ),
    apartado AS (
      SELECT r.producto_id::int AS product_id, r.branch_id,
             sum(CASE WHEN r.estado = 'pendiente' AND r.traslado_estado IS NOT NULL
                      THEN greatest(0, r.cantidad * r.factor * r.lleva - coalesce(r.traslado_por_llegar, 0))
                      ELSE r.cantidad * r.factor * r.lleva END) AS unidades
        FROM public.app_reservas r
       WHERE r.estado IN ('en_revision', 'pendiente', 'lista') AND r.producto_id = ANY (p_ids::bigint[])
       GROUP BY 1, 2
    )
    SELECT coalesce(json_agg(json_build_object(
             'product_id', coalesce(e.product_id, a.product_id), 'branch_id', coalesce(e.branch_id, a.branch_id),
             'existencia', coalesce(e.unidades, 0), 'apartadas', coalesce(a.unidades, 0),
             'disponibles', greatest(0, coalesce(e.unidades, 0) - coalesce(a.unidades, 0)))), '[]'::json)
      FROM existencia e
      FULL JOIN apartado a ON a.product_id = e.product_id AND a.branch_id = e.branch_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.reserva_amarrar_traslados(p_reserva bigint, p_requests uuid[], p_resto boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r public.app_reservas; v_viene json; v_falta_base numeric; v_toma numeric; v_tomado numeric := 0; v_salieron numeric := 0;
  v_todos_salieron boolean := true; v_origenes text; v_primero uuid; v_primero_desde bigint; v_falta integer; v_enc bigint; v_n integer := 0;
BEGIN
  SELECT * INTO r FROM public.app_reservas WHERE id = p_reserva FOR UPDATE;
  -- Bajo el candado de los traslados: dos ventanillas no pueden tomar lo mismo.
  PERFORM 1 FROM public.approval_requests WHERE id = ANY (p_requests) ORDER BY id FOR UPDATE;
  v_falta_base := r.cantidad * r.lleva * greatest(r.factor, 1);
  FOR v_viene IN SELECT x FROM json_array_elements(public.traslados_en_camino_a_sala(r.branch_id, r.producto_id)) x
                  WHERE (x->>'id')::uuid = ANY (p_requests) LOOP
    v_n := v_n + 1;
    v_toma := least((v_viene->>'unidades')::numeric, v_falta_base);
    CONTINUE WHEN v_toma <= 0;
    v_falta_base := v_falta_base - v_toma; v_tomado := v_tomado + v_toma;
    IF v_viene->>'estado' = 'enviado' THEN v_salieron := v_salieron + v_toma; ELSE v_todos_salieron := false; END IF;
    v_origenes := coalesce(v_origenes || ' y ', '') || (v_viene->>'origen');
    v_primero := coalesce(v_primero, (v_viene->>'id')::uuid);
    v_primero_desde := coalesce(v_primero_desde, (v_viene->>'origen_branch_id')::bigint);
    UPDATE public.approval_requests
       SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('reservas',
             CASE WHEN jsonb_typeof(metadata->'reservas') = 'array' THEN metadata->'reservas' ELSE '[]'::jsonb END
             || jsonb_build_array(jsonb_build_object('reserva_id', p_reserva, 'unidades', v_toma)))
     WHERE id = (v_viene->>'id')::uuid;
  END LOOP;
  IF v_n <> cardinality(p_requests) THEN
    RAISE EXCEPTION 'Uno de esos traslados ya no está en camino para apartar: vuelve a revisarlo.';
  END IF;
  v_falta := r.cantidad * r.lleva - floor(v_tomado / greatest(r.factor, 1))::integer;
  IF v_falta > 0 AND NOT p_resto THEN
    RAISE EXCEPTION 'Vienen % y se piden %: encarga el resto a Bodega o pide menos.', floor(v_tomado / greatest(r.factor, 1)), r.cantidad * r.lleva;
  END IF;
  IF v_falta > 20 THEN RAISE EXCEPTION 'Bodega encarga hasta 20 por pedido y faltan %.', v_falta; END IF;

  UPDATE public.app_reservas
     SET traslado_request_id = v_primero, traslado_desde = coalesce(v_primero_desde, traslado_desde),
         traslado_estado = CASE WHEN v_falta > 0 THEN 'bodega' WHEN v_todos_salieron THEN 'enviado' ELSE 'pedido' END,
         traslado_por_llegar = floor(v_salieron / greatest(r.factor, 1))::integer,
         traslado_nota = left(format('Viene de %s.', v_origenes), 300),
         updated_at = now()
   WHERE id = p_reserva;

  IF v_falta > 0 THEN
    INSERT INTO public.app_encargos (customer_id, branch_id, product_id, producto_nombre, factor, cantidad, nota_cliente, estado, pago_estado, reserva_id)
    VALUES (r.customer_id, r.branch_id, r.producto_id, r.producto_nombre, r.factor, v_falta,
            left('Para la reserva R-' || lpad(p_reserva::text, 6, '0')
                 || format(' (reservado a $%s %s)', to_char(r.precio_unitario, 'FM999990.00'), CASE WHEN r.lleva > 1 THEN 'por ' || r.lleva ELSE 'c/u' END), 300),
            'solicitado', 'pendiente', p_reserva)
    RETURNING id INTO v_enc;
    UPDATE public.app_reservas
       SET traslado_nota = left(format('Viene de %s; encargado a Bodega: %s (E-%s).', v_origenes, v_falta, lpad(v_enc::text, 6, '0')), 300)
     WHERE id = p_reserva;
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.reserva_encargar_a_bodega(p_id bigint, p_nota text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE r public.app_reservas; v_falta integer; v_enc bigint;
BEGIN
  SELECT * INTO r FROM public.app_reservas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa reserva no existe.'; END IF;
  IF NOT public.reserva_puede_manejar(r.branch_id) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF r.origen NOT IN ('sucursal', 'app') OR r.estado <> 'pendiente' THEN RAISE EXCEPTION 'Sólo una reserva que espera producto se encarga a Bodega.'; END IF;
  IF EXISTS (SELECT 1 FROM public.app_encargos e WHERE e.reserva_id = p_id AND e.estado IN ('solicitado', 'confirmado', 'aceptado', 'pedido', 'listo')) THEN
    RAISE EXCEPTION 'Ya hay un encargo a Bodega para esta reserva.';
  END IF;
  v_falta := r.cantidad * r.lleva - r.traslado_llegaron - r.traslado_por_llegar;
  IF v_falta <= 0 THEN RAISE EXCEPTION 'Ya viene todo lo de esta reserva.'; END IF;
  IF v_falta > 20 THEN RAISE EXCEPTION 'Bodega encarga hasta 20 por pedido y faltan %.', v_falta; END IF;
  INSERT INTO public.app_encargos (customer_id, branch_id, product_id, producto_nombre, factor, cantidad, nota_cliente, estado, pago_estado, reserva_id)
  VALUES (r.customer_id, r.branch_id, r.producto_id, r.producto_nombre, r.factor, v_falta,
          left(coalesce(nullif(btrim(p_nota), '') || ' · ', '') || 'Para la reserva R-' || lpad(p_id::text, 6, '0')
               || format(' (reservado a $%s %s)', to_char(r.precio_unitario, 'FM999990.00'), CASE WHEN r.lleva > 1 THEN 'por ' || r.lleva ELSE 'c/u' END), 300),
          'solicitado', 'pendiente', p_id)
  RETURNING id INTO v_enc;
  UPDATE public.app_reservas SET traslado_estado = 'bodega',
         traslado_nota = format('Encargado a Bodega: %s (E-%s).', v_falta, lpad(v_enc::text, 6, '0')), updated_at = now()
   WHERE id = p_id;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
  VALUES (public.auth_employee_id(), 'RESERVA_A_BODEGA', p_id::text, jsonb_build_object('encargo', v_enc, 'cantidad', v_falta), r.branch_id, 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'encargo', v_enc, 'codigo', 'E-' || lpad(v_enc::text, 6, '0'), 'cantidad', v_falta);
END $function$;

CREATE OR REPLACE FUNCTION public.reserva_sumar_llegada(p_id bigint, p_unidades integer, p_de text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE r public.app_reservas; v_cliente text;
BEGIN
  IF coalesce(p_unidades, 0) <= 0 THEN RETURN; END IF;
  UPDATE public.app_reservas
     SET traslado_llegaron = traslado_llegaron + p_unidades,
         traslado_por_llegar = greatest(traslado_por_llegar - p_unidades, 0), updated_at = now()
   WHERE id = p_id AND estado = 'pendiente'
  RETURNING * INTO r;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT initcap(split_part(name, ' ', 1)) INTO v_cliente FROM public.customers WHERE id = r.customer_id;
  IF r.traslado_llegaron >= r.cantidad * r.lleva THEN
    UPDATE public.app_reservas
       SET estado = 'lista', lista_at = now(), vence_at = now() + make_interval(hours => public.reserva_horas_al_preparar(r)),
           traslado_estado = 'recibido', traslado_nota = 'Llegó de ' || coalesce(p_de, 'otra sucursal') || '.', updated_at = now()
     WHERE id = p_id;
    PERFORM public.reserva_avisar_sala(p_id, 'Llegó y quedó apartada',
      format('%s × %s para %s llegó de %s. Ya está lista: avísale al cliente.', r.cantidad, r.producto_nombre,
             coalesce(v_cliente, 'el cliente'), coalesce(p_de, 'otra sucursal')), 'reserva_llego');
  ELSIF r.traslado_por_llegar > 0 THEN
    UPDATE public.app_reservas
       SET traslado_nota = format('Llegaron %s de %s; el resto viene en camino.', r.traslado_llegaron, r.cantidad * r.lleva), updated_at = now()
     WHERE id = p_id;
    PERFORM public.reserva_avisar_sala(p_id, 'Llegó una parte',
      format('De %s × %s para %s llegaron %s (de %s). El resto viene en camino: queda lista sola cuando llegue.',
             r.cantidad, r.producto_nombre, coalesce(v_cliente, 'el cliente'), r.traslado_llegaron, coalesce(p_de, 'otra sucursal')), 'reserva_parte');
  ELSE
    UPDATE public.app_reservas
       SET traslado_nota = format('Llegaron %s de %s.', r.traslado_llegaron, r.cantidad * r.lleva), updated_at = now()
     WHERE id = p_id;
    PERFORM public.reserva_avisar_sala(p_id, 'Llegó una parte',
      format('De %s × %s para %s llegaron %s. Pide el resto a otra sucursal o a Bodega, o habla con el cliente.',
             r.cantidad, r.producto_nombre, coalesce(v_cliente, 'el cliente'), r.traslado_llegaron), 'reserva_parte');
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.reserva_ajustar(p_id bigint, p_cantidad integer, p_alternativa jsonb DEFAULT NULL::jsonb, p_motivo text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r public.app_reservas; k record; x public.app_reservas;
  v_emp uuid := public.auth_employee_id();
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_t1 numeric; v_a1 numeric; v_resto numeric; v_cot json; v_t2 numeric := 0; v_a2 numeric := 0; v_sobra numeric;
  v_alt bigint; v_sobrante bigint;
  v_envio numeric; v_otra_abierta boolean; v_disp numeric; v_envio_a_favor boolean := false; v_codigo text;
BEGIN
  SELECT * INTO r FROM public.app_reservas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa reserva no existe.'; END IF;
  IF NOT public.reserva_puede_manejar(r.branch_id) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF r.estado NOT IN ('pendiente', 'lista') THEN RAISE EXCEPTION 'Sólo se ajusta una reserva abierta.'; END IF;
  IF EXISTS (SELECT 1 FROM public.apartado_aplicaciones a WHERE a.reserva_id = r.id) THEN
    RAISE EXCEPTION 'El anticipo de esta reserva ya se aplicó a una factura.';
  END IF;
  IF v_motivo IS NULL OR length(v_motivo) < 3 THEN RAISE EXCEPTION 'Escribe qué decidió el cliente.'; END IF;
  IF p_cantidad IS NULL OR p_cantidad < 0 OR p_cantidad > r.cantidad THEN RAISE EXCEPTION 'Del producto original se queda de 0 a %.', r.cantidad; END IF;
  IF p_cantidad = r.cantidad AND p_alternativa IS NULL THEN RAISE EXCEPTION 'Así no cambia nada.'; END IF;
  IF p_cantidad = 0 AND p_alternativa IS NULL THEN RAISE EXCEPTION 'Si no se lleva nada, cancela la reserva: lo pagado queda a su favor.'; END IF;
  IF EXISTS (SELECT 1 FROM public.app_encargos e WHERE e.reserva_id = p_id AND e.estado IN ('aceptado', 'pedido', 'listo')) THEN
    RAISE EXCEPTION 'Bodega ya pidió el resto de esta reserva: espera que llegue o habla con Bodega.';
  END IF;
  IF p_alternativa IS NOT NULL AND r.pedido IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.app_reservas y WHERE y.pedido = r.pedido AND coalesce(y.costo_envio, 0) > 0) THEN
    RAISE EXCEPTION 'Este pedido va a domicilio y la alternativa no viaja con él: ajusta lo que se queda; el resto queda a su favor para que pida la alternativa.';
  END IF;

  SELECT * INTO k FROM public.reserva_cuenta(p_id);
  v_envio := public.reserva_envio(p_id);
  v_otra_abierta := r.pedido IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.app_reservas y WHERE y.pedido = r.pedido AND y.id <> p_id
       AND y.estado IN ('en_revision', 'pendiente', 'lista', 'retirada'));
  -- Lo que se queda lleva su envío; si no se queda nada, el envío pasa al
  -- renglón que sigue (no es dinero de esta fila) o, sin ninguno, vuelve.
  v_t1 := round(coalesce(r.precio_unitario, 0) * p_cantidad + CASE WHEN p_cantidad > 0 THEN v_envio ELSE 0 END, 2);
  v_disp := round(k.pagado - CASE WHEN p_cantidad = 0 AND v_otra_abierta THEN least(v_envio, k.pagado) ELSE 0 END, 2);
  v_envio_a_favor := p_cantidad = 0 AND NOT v_otra_abierta AND v_envio > 0;
  v_a1 := least(v_disp, v_t1);
  v_resto := round(v_disp - v_a1, 2);

  IF p_alternativa IS NOT NULL THEN
    IF (p_alternativa->>'producto_id')::bigint = r.producto_id THEN RAISE EXCEPTION 'La alternativa tiene que ser otro producto.'; END IF;
    v_cot := public.apartado_cotizar(r.branch_id, jsonb_build_object('modo', 'nueva', 'customer_id', r.customer_id,
      'producto_id', p_alternativa->'producto_id', 'producto_nombre', p_alternativa->>'producto_nombre',
      'factor', p_alternativa->'factor', 'cantidad', p_alternativa->'cantidad', 'precio', p_alternativa->'precio'));
    v_t2 := (v_cot->>'total')::numeric;
    v_a2 := least(v_resto, v_t2);
    INSERT INTO public.app_reservas (customer_id, branch_id, origen, producto_id, producto_nombre, cantidad, factor,
        precio_unitario, precio_normal, estado, terminos_version, anticipo, lista_at, preparada_por,
        pago_estado, pago_metodo, pagado_at, ajuste_de)
    VALUES (r.customer_id, r.branch_id, 'sucursal', (p_alternativa->>'producto_id')::bigint, left(btrim(p_alternativa->>'producto_nombre'), 200),
        (p_alternativa->>'cantidad')::integer, greatest(coalesce((p_alternativa->>'factor')::integer, 1), 1),
        round((p_alternativa->>'precio')::numeric, 2), round((p_alternativa->>'precio')::numeric, 2), 'lista', r.terminos_version, v_a2, now(), v_emp,
        CASE WHEN v_a2 > 0 AND v_a2 >= v_t2 - 0.004 THEN 'pagado' WHEN v_a2 > 0 THEN 'anticipo' ELSE 'pendiente' END,
        CASE WHEN v_a2 > 0 THEN r.pago_metodo ELSE 'al_retirar' END, CASE WHEN v_a2 > 0 THEN now() END, p_id)
    RETURNING * INTO x;
    v_alt := x.id;
    UPDATE public.app_reservas SET vence_at = now() + make_interval(hours => public.reserva_horas_al_preparar(x)) WHERE id = v_alt;
  END IF;
  v_sobra := round(v_resto - v_a2, 2);

  UPDATE public.app_encargos SET estado = 'cancelado', cerrado_at = now(), updated_at = now(),
         nota_sucursal = left(coalesce(nota_sucursal || ' · ', '') || 'El cliente decidió otra cosa.', 300)
   WHERE reserva_id = p_id AND estado IN ('solicitado', 'confirmado');

  IF p_cantidad = 0 THEN
    UPDATE public.app_reservas
       SET estado = 'cancelada', cerrada_at = now(), cerrada_por = v_emp, updated_at = now(),
           -- Lo que pasó a la alternativa ya no es de esta fila; lo que sobra sí.
           -- Sin 'pagado': el saldo lo pone esta función, no el trigger de
           -- `app_reservas_guardas` (que daría el total entero por pagado en línea).
           anticipo = v_sobra, pago_estado = CASE WHEN v_sobra > 0 THEN 'anticipo' ELSE 'pendiente' END,
           traslado_nota = left(format('El cliente cambió todo%s.', CASE WHEN v_alt IS NOT NULL THEN ' por R-' || lpad(v_alt::text, 6, '0') ELSE '' END), 300),
           saldo_favor = CASE WHEN v_sobra > 0 THEN v_sobra END,
           saldo_favor_vence = CASE WHEN v_sobra > 0 THEN v_hoy + public.saldo_favor_dias() END,
           saldo_favor_origen = CASE WHEN v_sobra > 0 THEN 'anticipo' END,
           saldo_incluye_envio = saldo_incluye_envio OR v_envio_a_favor
     WHERE id = p_id;
  ELSE
    UPDATE public.app_reservas
       SET cantidad = p_cantidad, anticipo = v_a1,
           pago_estado = CASE WHEN v_a1 > 0 AND v_a1 >= v_t1 - 0.004 THEN 'pagado' WHEN v_a1 > 0 THEN 'anticipo' ELSE 'pendiente' END,
           traslado_nota = left(format('El cliente se queda con %s de %s%s.', p_cantidad, r.cantidad,
             CASE WHEN v_alt IS NOT NULL THEN ' y lleva R-' || lpad(v_alt::text, 6, '0') ELSE '' END), 300),
           updated_at = now()
     WHERE id = p_id
    RETURNING * INTO x;
    IF x.estado = 'pendiente' AND x.traslado_llegaron >= x.cantidad * x.lleva THEN
      UPDATE public.app_reservas SET estado = 'lista', lista_at = now(), preparada_por = v_emp, traslado_estado = 'recibido',
             vence_at = now() + make_interval(hours => public.reserva_horas_al_preparar(x)), updated_at = now()
       WHERE id = p_id;
    END IF;
    IF v_sobra > 0 THEN
      INSERT INTO public.app_reservas (customer_id, branch_id, origen, producto_id, producto_nombre, cantidad, factor,
          precio_unitario, precio_normal, estado, terminos_version, anticipo, pago_estado, pago_metodo, pagado_at,
          cerrada_at, cerrada_por, saldo_favor, saldo_favor_vence, saldo_favor_origen, ajuste_de)
      VALUES (r.customer_id, r.branch_id, 'sucursal', r.producto_id, left('Sobrante de R-' || lpad(p_id::text, 6, '0') || ' · ' || r.producto_nombre, 200),
          1, r.factor, 0, 0, 'cancelada', r.terminos_version, v_sobra, 'anticipo', r.pago_metodo, now(),
          now(), v_emp, v_sobra, v_hoy + public.saldo_favor_dias(), 'anticipo', p_id)
      RETURNING id INTO v_sobrante;
    END IF;
  END IF;

  -- El cliente de la app se entera por la app de lo que quedó (la sala ya lo
  -- habló con él: el motivo dice qué decidió).
  IF r.origen = 'app' THEN
    v_codigo := coalesce(r.pedido, 'R-' || lpad(p_id::text, 6, '0'));
    INSERT INTO public.app_cliente_avisos (customer_id, tipo, ref, titulo, cuerpo, url)
    VALUES (r.customer_id, 'reserva', 'base:ajuste:' || p_id || ':' || coalesce(v_alt, 0) || ':' || p_cantidad, 'Tu reserva cambió',
            CASE WHEN p_cantidad > 0
                 THEN format('Te quedas con %s de %s de %s.', p_cantidad, r.cantidad, coalesce(r.producto_nombre, 'tu reserva'))
                 ELSE format('Cambiaste %s por otro producto.', coalesce(r.producto_nombre, 'tu reserva')) END
              || CASE WHEN v_alt IS NOT NULL THEN format(' Te apartamos %s × %s en la sucursal.', (p_alternativa->>'cantidad')::integer, left(btrim(p_alternativa->>'producto_nombre'), 120)) ELSE '' END
              || CASE WHEN v_sobra > 0 THEN format(' %s quedan a tu favor por %s días, para otra compra en cualquier sucursal.',
                                                   to_char(v_sobra, 'FM$999,990.00'), public.saldo_favor_dias()) ELSE '' END,
            '/reservas')
    ON CONFLICT (customer_id, tipo, ref) DO NOTHING;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
  VALUES (v_emp, 'RESERVA_AJUSTADA', p_id::text,
          jsonb_build_object('antes', r.cantidad, 'queda', p_cantidad, 'alternativa', p_alternativa, 'nueva', v_alt,
                             'pagado', k.pagado, 'queda_pagado', v_a1, 'pasa_a_alternativa', v_a2, 'a_favor', v_sobra, 'motivo', v_motivo,
                             'origen', r.origen, 'pago_metodo', r.pago_metodo, 'envio', v_envio, 'envio_a_favor', v_envio_a_favor),
          r.branch_id, 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'alternativa', CASE WHEN v_alt IS NOT NULL THEN 'R-' || lpad(v_alt::text, 6, '0') END,
                           'a_favor', v_sobra, 'cancelada', p_cantidad = 0);
END $function$;

CREATE OR REPLACE FUNCTION public.app_encargos_seguir()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE r public.app_reservas; v_dest uuid[]; v_cod text := 'E-' || lpad(NEW.id::text, 6, '0'); v_cliente text;
  v_falta numeric; v_devolver numeric;
BEGIN
  IF NEW.estado IS NOT DISTINCT FROM OLD.estado THEN RETURN NULL; END IF;
  BEGIN
    IF NEW.reserva_id IS NOT NULL THEN
      SELECT * INTO r FROM public.app_reservas WHERE id = NEW.reserva_id FOR UPDATE;
      IF NOT FOUND OR r.estado <> 'pendiente' THEN RETURN NULL; END IF;
      IF NEW.estado = 'confirmado' THEN
        IF round(NEW.precio_unitario, 2) = round(r.precio_unitario, 2) OR (r.lleva > 1 AND r.pago_estado = 'pagado') THEN
          -- Mismo precio, o una promoción ya pagada (su precio es por varias
          -- unidades y quedó fijo): no hay nada que preguntarle al cliente.
          UPDATE public.app_encargos SET estado = 'aceptado', updated_at = now() WHERE id = NEW.id;
          UPDATE public.app_reservas SET traslado_estado = 'bodega',
                 traslado_nota = format('Bodega lo consigue para el %s (%s).', to_char(NEW.fecha_estimada, 'DD/MM'), v_cod), updated_at = now()
           WHERE id = r.id;
          PERFORM public.reserva_avisar_sala(r.id, 'Bodega lo consigue',
            format('%s × %s llega aprox. el %s, al mismo precio. Avísale al cliente.', NEW.cantidad, NEW.producto_nombre,
                   to_char(NEW.fecha_estimada, 'DD/MM')), 'reserva_bodega_si');
        ELSE
          UPDATE public.app_reservas SET traslado_estado = 'precio',
                 traslado_nota = left(format('Bodega lo consigue a $%s c/u (reservado a $%s), para el %s. Pregúntale al cliente.',
                   to_char(NEW.precio_unitario, 'FM999990.00'), to_char(r.precio_unitario, 'FM999990.00'), to_char(NEW.fecha_estimada, 'DD/MM')), 300),
                 updated_at = now()
           WHERE id = r.id;
          PERFORM public.reserva_avisar_sala(r.id, 'Bodega lo consigue a otro precio',
            format('%s × %s: $%s c/u en vez de $%s, para el %s. Pregúntale al cliente si lo acepta.', NEW.cantidad, NEW.producto_nombre,
                   to_char(NEW.precio_unitario, 'FM999990.00'), to_char(r.precio_unitario, 'FM999990.00'), to_char(NEW.fecha_estimada, 'DD/MM')),
            'reserva_bodega_precio');
        END IF;
      ELSIF NEW.estado = 'rechazado' THEN
        UPDATE public.app_reservas SET traslado_estado = 'sin_existencia',
               traslado_nota = left('Bodega no lo consigue: ' || coalesce(NEW.nota_sucursal, 'sin motivo') || '.', 300), updated_at = now()
         WHERE id = r.id;
        PERFORM public.reserva_avisar_sala(r.id, 'Bodega no lo consigue',
          format('%s × %s: %s. Habla con el cliente: lo que llegó, una alternativa, o cancelar (lo pagado queda a su favor).',
                 NEW.cantidad, NEW.producto_nombre, coalesce(lower(NEW.nota_sucursal), 'no se consigue')), 'reserva_bodega_no');
      ELSIF NEW.estado = 'listo' THEN
        -- Llegó a la sala: cuenta como llegada y el encargo se cierra (lo cobra la reserva).
        UPDATE public.app_encargos SET estado = 'entregado', cerrado_at = now(), updated_at = now() WHERE id = NEW.id;
        PERFORM public.reserva_sumar_llegada(r.id, floor(NEW.cantidad * greatest(NEW.factor, 1)::numeric / greatest(r.factor, 1))::integer, 'Bodega');
      END IF;
      RETURN NULL;
    END IF;

    -- Encargo suelto: la sala se entera de lo que respondió Bodega. Con un
    -- anticipo ya dejado (2026-11-21) pasa directo a «aceptado» y el aviso
    -- dice qué queda: lo que falta, lo que se devuelve o que ya está pagado.
    IF OLD.estado = 'solicitado' AND NEW.estado IN ('confirmado', 'rechazado', 'aceptado') THEN
      v_dest := public.destinatarios_de_reservas(NEW.branch_id);
      IF v_dest IS NULL THEN RETURN NULL; END IF;
      SELECT initcap(split_part(name, ' ', 1)) INTO v_cliente FROM public.customers WHERE id = NEW.customer_id;
      v_falta := round(greatest(coalesce(NEW.anticipo, 0) - coalesce(NEW.abonado, 0), 0), 2);
      v_devolver := round(greatest(coalesce(NEW.abonado, 0) - coalesce(NEW.anticipo, 0), 0), 2);
      PERFORM public.notify_employees(v_dest, 'ENCARGO_APP',
        CASE NEW.estado WHEN 'rechazado' THEN 'Bodega no consigue el encargo · ' ELSE 'Bodega confirmó el encargo · ' END || v_cod,
        CASE NEW.estado
          WHEN 'confirmado' THEN format('%s × %s para %s: $%s c/u, llega aprox. el %s. Avísale al cliente; se cobra en «Por cobrar».',
                                        NEW.cantidad, NEW.producto_nombre, coalesce(v_cliente, 'el cliente'),
                                        to_char(NEW.precio_unitario, 'FM999990.00'), to_char(NEW.fecha_estimada, 'DD/MM'))
          WHEN 'aceptado' THEN format('%s × %s para %s: $%s c/u, llega aprox. el %s. Ya dejó anticipo: %s',
                                      NEW.cantidad, NEW.producto_nombre, coalesce(v_cliente, 'el cliente'),
                                      to_char(NEW.precio_unitario, 'FM999990.00'), to_char(NEW.fecha_estimada, 'DD/MM'),
                                      CASE WHEN v_falta > 0.004 THEN 'faltan $' || to_char(v_falta, 'FM999990.00') || ' al retirar.'
                                           WHEN v_devolver > 0.004 THEN 'al retirar se le devuelven $' || to_char(v_devolver, 'FM999990.00') || ' en efectivo.'
                                           ELSE 'ya está pagado.' END)
          ELSE format('%s × %s para %s: %s. Avísale al cliente%s', NEW.cantidad, NEW.producto_nombre,
                      coalesce(v_cliente, 'el cliente'), coalesce(lower(NEW.nota_sucursal), 'no se puede conseguir'),
                      CASE WHEN NEW.saldo_reserva_id IS NOT NULL AND OLD.saldo_reserva_id IS NULL
                           THEN '; lo que dejó quedó a su favor.' ELSE '.' END)
        END,
        '/', jsonb_build_object('encargo', NEW.id, 'check_key', 'encargo_resp:' || NEW.id), true, NEW.branch_id::integer);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'app_encargos_seguir: encargo % (%)', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $function$;

-- Un trabajo propio, aparte de `reservas_vencer`: si uno falla, el otro sigue.
SELECT cron.schedule('invitado-pagos-revisar-15min', '11-59/15 * * * *', 'SELECT public.invitado_pagos_revisar()');
