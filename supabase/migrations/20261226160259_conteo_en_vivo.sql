SET lock_timeout = '5s';

-- Ver en vivo quién cuenta qué, y no contar dos veces lo mismo.
-- Lo que cada quien tiene abierto viaja por un canal privado y NO se guarda:
-- aquí sólo está quién puede entrar al canal y la respuesta de la persona
-- («es otro estante») cuando el producto ya lo había contado alguien.

ALTER TABLE public.inventario_inicial_lineas ADD COLUMN IF NOT EXISTS confirmado boolean;
ALTER TABLE public.conteo_anotaciones ADD COLUMN IF NOT EXISTS confirmado boolean;
COMMENT ON COLUMN public.inventario_inicial_lineas.confirmado IS 'true: quien contó dijo que es otro estante. false: contó sin saber que otra persona ya lo había contado o sin que hubiera. NULL: de antes.';
COMMENT ON COLUMN public.conteo_anotaciones.confirmado IS 'Igual que inventario_inicial_lineas.confirmado.';

-- ── Quién entra al canal ────────────────────────────────────────────────────
-- «conteo:i:<id>» es un inventario inicial; «conteo:n:<uuid>», un conteo normal.
-- Un tema con otra forma no entra. Sólo mientras se está contando.
CREATE OR REPLACE FUNCTION public.conteo_en_vivo_puede(p_tema text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario;
BEGIN
  IF p_tema ~ '^conteo:i:[0-9]{1,15}$' THEN
    RETURN EXISTS (SELECT 1 FROM inventario_inicial i WHERE i.id = split_part(p_tema, ':', 3)::bigint AND i.estado = 'ABIERTO'
                      AND (inventario_inicial_dirige() OR i.id IN (SELECT inventario_inicial_mios())));
  ELSIF p_tema ~ '^conteo:n:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    SELECT * INTO v_c FROM conteos_inventario WHERE id = split_part(p_tema, ':', 3)::uuid;
    RETURN coalesce(v_c.status IN ('BORRADOR', 'EN_PROGRESO')
       AND auth_has_module_permission('conteo_inventario', 'can_edit') AND auth_no_bloqueado()
       AND (auth_module_scope('conteo_inventario') = 'ALL' OR v_c.branch_id = auth_employee_branch_id()), false);
  END IF;
  RETURN false;
END $$;
REVOKE EXECUTE ON FUNCTION public.conteo_en_vivo_puede(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_en_vivo_puede(text) TO authenticated, service_role;

CREATE POLICY conteo_en_vivo_escuchar ON realtime.messages FOR SELECT TO authenticated
  USING (extension IN ('broadcast', 'presence') AND (SELECT realtime.topic()) LIKE 'conteo:%' AND (SELECT public.conteo_en_vivo_puede((SELECT realtime.topic()))));
CREATE POLICY conteo_en_vivo_avisar ON realtime.messages FOR INSERT TO authenticated
  WITH CHECK (extension IN ('broadcast', 'presence') AND (SELECT realtime.topic()) LIKE 'conteo:%' AND (SELECT public.conteo_en_vivo_puede((SELECT realtime.topic()))));

-- ── «¿Ya lo contaron?», una lectura al elegir el producto ───────────────────
-- Conteos normales: a ciegas. Dice quién, dónde y cuándo; cuánto, sólo a quien
-- dirige el conteo o puede ver el sistema (a los demás les llega null). El inventario
-- inicial lo lee directo de su tabla, con su permiso de siempre.
CREATE OR REPLACE FUNCTION public.conteo_ya_contado(p_conteo_id uuid, p_producto integer)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_edit'); v_ve boolean := conteo_puede_dirigir(v_c) OR conteo_puede_ver_sistema(p_conteo_id);
BEGIN
  RETURN (SELECT coalesce(json_agg(json_build_object('id', x.id, 'confirmado', x.confirmado, 'quien', x.quien, 'nombre', e.nombre_corto, 'photo_url', e.photo_url, 'cuando', x.cuando,
             'cantidad', CASE WHEN v_ve THEN x.cantidad END, 'item_id', x.item_id, 'presentacion', x.presentacion, 'lote', x.lote, 'vence', x.vence, 'vencidos', x.vencidos,
             'zona_id', x.zona_id, 'zona', z.nombre, 'ubicacion_id', x.ubicacion_id) ORDER BY x.cuando DESC), '[]'::json)
    FROM (
      SELECT q.* FROM (
        SELECT a.id, a.confirmado, a.contado_por quien, a.contado_el cuando, i.id item_id, i.presentacion, i.lote, i.fecha_vencimiento vence, i.is_vencidos vencidos, a.zona_id, a.ubicacion_id, a.cantidad
          FROM conteo_inventario_items i JOIN conteo_anotaciones a ON a.item_id = i.id AND a.anulada_at IS NULL
         WHERE i.conteo_id = v_c.id AND i.erp_product_id = p_producto
        UNION ALL
        SELECT NULL, NULL, i.contado_por, i.contado_at, i.id, i.presentacion, i.lote, i.fecha_vencimiento, i.is_vencidos, NULL, NULL, i.fisico_cantidad
          FROM conteo_inventario_items i
         WHERE i.conteo_id = v_c.id AND i.erp_product_id = p_producto AND i.fisico_cantidad IS NOT NULL AND i.estado_item = 'CONTADO'
           AND NOT EXISTS (SELECT 1 FROM conteo_anotaciones a WHERE a.item_id = i.id AND a.anulada_at IS NULL)
      ) q ORDER BY q.cuando DESC LIMIT 30) x
    LEFT JOIN employees e ON e.id = x.quien LEFT JOIN conteo_zonas z ON z.id = x.zona_id);
END $$;
REVOKE EXECUTE ON FUNCTION public.conteo_ya_contado(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_ya_contado(uuid, integer) TO authenticated, service_role;

-- ── Lo que quedó repetido sin que nadie lo confirmara ───────────────────────
-- Dos personas, el mismo renglón y la misma zona (o sin zona), y la segunda no
-- dijo que era otro estante: pasa cuando se contó sin señal.
CREATE OR REPLACE FUNCTION public.conteo_repetidos(p_conteo_id uuid)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_view');
BEGIN
  IF NOT conteo_puede_dirigir(v_c) THEN RETURN '[]'::json; END IF;
  RETURN (WITH a AS MATERIALIZED (
      SELECT x.id, x.item_id, x.contado_por, x.contado_el, x.cantidad, x.zona_id, x.ubicacion_id, x.confirmado FROM conteo_anotaciones x
       WHERE x.conteo_id = v_c.id AND x.anulada_at IS NULL AND NOT x.recuento
    ), dudosas AS (
      SELECT s.id, s.item_id FROM a s WHERE s.confirmado = false AND EXISTS (
        SELECT 1 FROM a p WHERE p.item_id = s.item_id AND p.contado_por IS DISTINCT FROM s.contado_por AND (p.contado_el, p.id) < (s.contado_el, s.id)
           AND coalesce(p.zona_id = s.zona_id, true) AND coalesce(p.ubicacion_id = s.ubicacion_id, true))
    )
    SELECT coalesce(json_agg(json_build_object('item_id', i.id, 'producto_id', i.erp_product_id, 'producto', p.nombre, 'presentacion', i.presentacion, 'lote', i.lote, 'vence', i.fecha_vencimiento,
             'dudosas', d.ids,
             'partes', (SELECT json_agg(json_build_object('id', a.id, 'cantidad', a.cantidad, 'cuando', a.contado_el, 'zona', z.nombre,
                           'quien', a.contado_por, 'nombre', e.nombre_corto, 'photo_url', e.photo_url) ORDER BY a.contado_el, a.id)
                          FROM a LEFT JOIN employees e ON e.id = a.contado_por LEFT JOIN conteo_zonas z ON z.id = a.zona_id WHERE a.item_id = i.id)) ORDER BY p.nombre, i.lote), '[]'::json)
      FROM (SELECT item_id, array_agg(id) ids FROM dudosas GROUP BY 1) d JOIN conteo_inventario_items i ON i.id = d.item_id JOIN products p ON p.id = i.erp_product_id);
END $$;
REVOKE EXECUTE ON FUNCTION public.conteo_repetidos(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_repetidos(uuid) TO authenticated, service_role;

-- «Está bien, son dos estantes». Lo dice quien dirige.
CREATE OR REPLACE FUNCTION public.conteo_confirmar_repetido(p_conteo_id uuid, p_ids bigint[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_edit'); v_n int;
BEGIN
  IF NOT conteo_puede_dirigir(v_c) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF v_c.status NOT IN ('BORRADOR','EN_PROGRESO') THEN RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE'; END IF;
  UPDATE conteo_anotaciones SET confirmado = true WHERE conteo_id = v_c.id AND id = ANY (p_ids) AND anulada_at IS NULL AND confirmado IS DISTINCT FROM true;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
REVOKE EXECUTE ON FUNCTION public.conteo_confirmar_repetido(uuid, bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_confirmar_repetido(uuid, bigint[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.inventario_inicial_confirmar_repetido(p_id bigint, p_lineas bigint[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_n int; v_estado text;
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT estado INTO v_estado FROM inventario_inicial WHERE id = p_id FOR KEY SHARE;
  IF v_estado IS DISTINCT FROM 'ABIERTO' THEN RAISE EXCEPTION 'INVENTARIO_CERRADO'; END IF;
  UPDATE inventario_inicial_lineas SET confirmado = true, updated_at = now()
   WHERE inventario_id = p_id AND id = ANY (p_lineas) AND anulada_at IS NULL AND confirmado IS DISTINCT FROM true;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_confirmar_repetido(bigint, bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_confirmar_repetido(bigint, bigint[]) TO authenticated, service_role;

-- ── Las que guardan: lo de siempre y la respuesta de la persona ─────────────

DROP FUNCTION public.conteo_anotar(p_conteo_id uuid, p_clave uuid, p_cantidad integer, p_contado_el timestamp with time zone, p_item_id uuid, p_producto integer, p_presentacion text, p_lote text, p_vence date, p_vencidos boolean, p_zona_id bigint, p_ubicacion_id bigint, p_precio numeric, p_precio_unidades integer, p_reloj timestamp with time zone, p_reemplaza jsonb);
CREATE OR REPLACE FUNCTION public.conteo_anotar(p_conteo_id uuid, p_clave uuid, p_cantidad integer, p_contado_el timestamp with time zone, p_item_id uuid DEFAULT NULL::uuid, p_producto integer DEFAULT NULL::integer, p_presentacion text DEFAULT NULL::text, p_lote text DEFAULT NULL::text, p_vence date DEFAULT NULL::date, p_vencidos boolean DEFAULT false, p_zona_id bigint DEFAULT NULL::bigint, p_ubicacion_id bigint DEFAULT NULL::bigint, p_precio numeric DEFAULT NULL::numeric, p_precio_unidades integer DEFAULT NULL::integer, p_reloj timestamp with time zone DEFAULT NULL::timestamp with time zone, p_reemplaza jsonb DEFAULT NULL::jsonb, p_confirmado boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_c conteos_inventario; v_i conteo_inventario_items; v_a conteo_anotaciones; v_vieja conteo_anotaciones; v_yo uuid := auth_employee_id();
  -- `p_reloj`: la hora que marca el teléfono al enviar. Si va adelantado o
  -- atrasado, la hora del conteo se corrige lo mismo.
  v_el timestamptz := least(coalesce(p_contado_el + CASE WHEN abs(extract(epoch FROM now() - p_reloj)) > 15 THEN now() - p_reloj ELSE interval '0' END, now()), now()); v_item uuid := p_item_id; v_prod int := p_producto; v_antes int; v_area boolean; r record;
BEGIN
  SELECT * INTO v_c FROM conteos_inventario WHERE id = p_conteo_id FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_edit'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND v_c.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;

  -- El reintento se contesta antes de mirar si el conteo sigue abierto.
  SELECT * INTO v_a FROM conteo_anotaciones WHERE clave = p_clave;
  IF FOUND THEN
    IF v_a.conteo_id <> p_conteo_id THEN RAISE EXCEPTION 'CLAVE_DE_OTRO_CONTEO'; END IF;
    RETURN jsonb_build_object('id', v_a.id, 'item_id', v_a.item_id, 'repetida', true);
  END IF;
  IF v_c.status NOT IN ('BORRADOR','EN_PROGRESO') THEN RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE'; END IF;
  IF p_cantidad IS NULL OR p_cantidad < 0 THEN RAISE EXCEPTION 'CANTIDAD_INVALIDA'; END IF;
  IF p_precio IS NOT NULL AND p_precio_unidades IS NULL THEN RAISE EXCEPTION 'PRECIO_SIN_EMPAQUE'; END IF;
  IF v_el < v_c.created_at THEN RAISE EXCEPTION 'CONTADO_ANTES_DEL_CONTEO'; END IF;
  IF p_zona_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM conteo_zonas WHERE id = p_zona_id AND conteo_id = p_conteo_id) THEN RAISE EXCEPTION 'ZONA_DE_OTRO_CONTEO'; END IF;
  IF p_ubicacion_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sucursal_ubicaciones WHERE id = p_ubicacion_id AND branch_id = v_c.branch_id) THEN RAISE EXCEPTION 'UBICACION_DE_OTRA_SUCURSAL'; END IF;

  IF v_item IS NOT NULL THEN
    SELECT erp_product_id INTO v_prod FROM conteo_inventario_items WHERE id = v_item AND conteo_id = p_conteo_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'ITEM_NO_ENCONTRADO'; END IF;
  END IF;
  -- Uno a la vez por producto y conteo: dos teléfonos no crean el mismo lote dos veces.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_conteo_id::text || ':' || v_prod, 0));

  -- El área de vencidos sólo donde el conteo la tiene. En las demás se cuenta en
  -- su renglón normal, marcado: así no sale una diferencia que no existe.
  v_area := coalesce(p_vencidos, false) AND EXISTS (SELECT 1 FROM conteo_inventario_items x WHERE x.conteo_id = p_conteo_id AND x.is_vencidos AND NOT x.es_agregado_manual);
  IF v_item IS NULL THEN
    SELECT i.id INTO v_item FROM conteo_inventario_items i
     WHERE i.conteo_id = p_conteo_id AND i.erp_product_id = v_prod AND i.is_vencidos = v_area
       AND i.grupo_key = conteo_grupo_key(v_prod, p_presentacion)
       AND (v_c.modo = 'SIMPLE' OR (lote_normal(i.lote) = lote_normal(p_lote) AND i.fecha_vencimiento IS NOT DISTINCT FROM p_vence))
     ORDER BY i.es_agregado_manual, i.id LIMIT 1;
    IF v_item IS NULL THEN
      v_item := (agregar_item_conteo(p_conteo_id, v_prod, p_presentacion, p_lote, p_vence, v_area)->>'id')::uuid;
    END IF;
  END IF;

  SELECT * INTO v_i FROM conteo_inventario_items WHERE id = v_item FOR UPDATE;
  PERFORM conteo_cantidad_posible(p_cantidad, v_i.sistema_cantidad);
  v_antes := v_i.fisico_cantidad;
  -- Lo que ya estaba escrito sin anotaciones (la pantalla anterior) no se pierde.
  IF v_antes > 0 AND NOT EXISTS (SELECT 1 FROM conteo_anotaciones WHERE item_id = v_item) THEN
    INSERT INTO conteo_anotaciones (clave, conteo_id, item_id, cantidad, contado_por, contado_el)
    VALUES (gen_random_uuid(), p_conteo_id, v_item, v_antes, v_i.contado_por, coalesce(v_i.contado_at, v_el));
  END IF;

  INSERT INTO conteo_anotaciones (clave, conteo_id, item_id, zona_id, ubicacion_id, cantidad, precio_impreso, precio_unidades, vencido, confirmado, contado_por, contado_el)
  VALUES (p_clave, p_conteo_id, v_item, p_zona_id, p_ubicacion_id, p_cantidad, p_precio, CASE WHEN p_precio IS NOT NULL THEN p_precio_unidades END,
    NOT v_i.is_vencidos AND (coalesce(p_vencidos, false) OR coalesce(v_i.fecha_vencimiento < date_trunc('month', now() AT TIME ZONE 'America/El_Salvador')::date, false)), p_confirmado, v_yo, v_el)
  ON CONFLICT (clave) DO NOTHING RETURNING * INTO v_a;
  IF v_a.id IS NULL THEN
    SELECT * INTO v_a FROM conteo_anotaciones WHERE clave = p_clave;
    RETURN jsonb_build_object('id', v_a.id, 'item_id', v_a.item_id, 'repetida', true);
  END IF;
  -- Lo contado antes de terminar la zona que llega tarde no la vuelve a abrir.
  UPDATE conteo_zonas SET estado = 'CONTANDO', terminada_por = NULL, terminada_at = NULL
   WHERE id = p_zona_id AND (estado = 'PENDIENTE' OR (estado = 'LISTA' AND v_el > terminada_at));
  INSERT INTO conteo_zona_personas (zona_id, employee_id) SELECT p_zona_id, v_yo WHERE p_zona_id IS NOT NULL AND v_yo IS NOT NULL ON CONFLICT DO NOTHING;

  -- Lo que esta captura corrige, en la misma operación. Si lo corregido todavía
  -- no llegó (sigue en el teléfono), su clave queda usada y anulada: si llega
  -- después, no suma.
  FOR r IN SELECT nullif(x->>'id', '')::bigint id, nullif(x->>'clave', '')::uuid clave FROM jsonb_array_elements(coalesce(p_reemplaza, '[]'::jsonb)) x LOOP
    CONTINUE WHEN r.clave = p_clave;
    v_vieja := NULL;
    SELECT * INTO v_vieja FROM conteo_anotaciones WHERE conteo_id = p_conteo_id AND (id = r.id OR clave = r.clave) FOR UPDATE;
    IF v_vieja.id IS NULL THEN
      IF r.clave IS NULL THEN RAISE EXCEPTION 'ANOTACION_NO_ENCONTRADA'; END IF;
      INSERT INTO conteo_anotaciones (clave, conteo_id, item_id, zona_id, cantidad, contado_por, contado_el, anulada_por, anulada_at)
      VALUES (r.clave, p_conteo_id, v_item, p_zona_id, 0, v_yo, v_el, v_yo, now()) ON CONFLICT (clave) DO NOTHING;
      -- Entró justo ahora desde otra petición: se repite y la encuentra.
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'SE_CRUZO'; END IF;
    ELSIF v_vieja.anulada_at IS NULL THEN
      IF v_vieja.contado_por IS DISTINCT FROM v_yo AND NOT conteo_puede_dirigir(v_c) THEN RAISE EXCEPTION 'ANOTACION_AJENA'; END IF;
      UPDATE conteo_anotaciones SET anulada_por = v_yo, anulada_at = now() WHERE id = v_vieja.id;
      IF v_vieja.item_id <> v_item THEN
        PERFORM 1 FROM conteo_inventario_items WHERE id = v_vieja.item_id FOR UPDATE;
        PERFORM conteo_rehacer_item(v_vieja.item_id);
        INSERT INTO conteo_inventario_item_history (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
        SELECT id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, 'Anotación corregida', v_yo, CASE WHEN fisico_cantidad IS NULL THEN 'BORRADO' ELSE 'EDICION' END
          FROM conteo_inventario_items WHERE id = v_vieja.item_id;
      END IF;
    END IF;
  END LOOP;
  PERFORM conteo_rehacer_item(v_item);

  SELECT * INTO v_i FROM conteo_inventario_items WHERE id = v_item;
  INSERT INTO conteo_inventario_item_history (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
  VALUES (v_item, v_i.fisico_cantidad, v_i.sistema_cantidad, v_i.diferencia, v_i.estado_item, v_i.nota, v_yo, CASE WHEN v_antes IS NULL THEN 'CAPTURA' ELSE 'EDICION' END);
  -- A ciegas: quien cuenta no recibe lo que dice el sistema.
  RETURN jsonb_build_object('id', v_a.id, 'item_id', v_item, 'repetida', false, 'total', v_i.fisico_cantidad);
END $function$;
REVOKE EXECUTE ON FUNCTION public.conteo_anotar(p_conteo_id uuid, p_clave uuid, p_cantidad integer, p_contado_el timestamp with time zone, p_item_id uuid, p_producto integer, p_presentacion text, p_lote text, p_vence date, p_vencidos boolean, p_zona_id bigint, p_ubicacion_id bigint, p_precio numeric, p_precio_unidades integer, p_reloj timestamp with time zone, p_reemplaza jsonb, p_confirmado boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_anotar(p_conteo_id uuid, p_clave uuid, p_cantidad integer, p_contado_el timestamp with time zone, p_item_id uuid, p_producto integer, p_presentacion text, p_lote text, p_vence date, p_vencidos boolean, p_zona_id bigint, p_ubicacion_id bigint, p_precio numeric, p_precio_unidades integer, p_reloj timestamp with time zone, p_reemplaza jsonb, p_confirmado boolean) TO authenticated, service_role;

DROP FUNCTION public.inventario_inicial_anotar(p_id bigint, p_clave uuid, p_codigo text, p_product_id integer, p_descripcion text, p_presentacion text, p_factor integer, p_lote text, p_vence date, p_cantidad integer, p_vineta numeric, p_srs jsonb);
CREATE OR REPLACE FUNCTION public.inventario_inicial_anotar(p_id bigint, p_clave uuid, p_codigo text, p_product_id integer, p_descripcion text, p_presentacion text, p_factor integer, p_lote text, p_vence date, p_cantidad integer, p_vineta numeric DEFAULT NULL::numeric, p_srs jsonb DEFAULT NULL::jsonb, p_confirmado boolean DEFAULT NULL::boolean)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_id bigint; v_estado text; v_reg boolean; v_per boolean; v_lote text := nullif(upper(btrim(p_lote)), '');
  v_srs jsonb := inventario_inicial_srs_leer(p_srs);
BEGIN
  IF NOT (inventario_inicial_dirige() OR p_id IN (SELECT inventario_inicial_mios())) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT id INTO v_id FROM inventario_inicial_lineas WHERE clave = p_clave AND inventario_id = p_id;
  IF FOUND THEN RETURN v_id; END IF;
  SELECT estado INTO v_estado FROM inventario_inicial WHERE id = p_id FOR KEY SHARE;
  IF v_estado IS DISTINCT FROM 'ABIERTO' THEN RAISE EXCEPTION 'INVENTARIO_CERRADO'; END IF;
  IF p_vence IS NOT NULL AND (p_vence < DATE '2015-01-01' OR p_vence > current_date + interval '15 years') THEN
    RAISE EXCEPTION 'VENCE_FUERA_DE_RANGO'; END IF;
  PERFORM conteo_cantidad_posible(p_cantidad, NULL);
  IF p_vineta < 0 THEN RAISE EXCEPTION 'VINETA_NO_VALIDA'; END IF;
  IF p_product_id IS NOT NULL THEN
    SELECT coalesce(regulado, false), coalesce(perecedero, false) INTO v_reg, v_per FROM products WHERE id = p_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
    IF nullif(btrim(p_presentacion), '') IS NULL THEN RAISE EXCEPTION 'PRESENTACION_REQUERIDA'; END IF;
    IF v_reg AND (v_lote IS NULL OR conteo_lote_es_generico(v_lote)) THEN RAISE EXCEPTION 'LOTE_REQUERIDO'; END IF;
    IF (v_reg OR v_per) AND p_vence IS NULL THEN RAISE EXCEPTION 'VENCE_REQUERIDO'; END IF;
  END IF;
  INSERT INTO inventario_inicial_lineas (inventario_id, clave, codigo, product_id, descripcion, presentacion, factor, lote, vence, cantidad, contado_por, vineta,
                                         srs_resultado, srs_registro, srs_nombre, srs_consultado_at, srs_consultado_por, confirmado)
  VALUES (p_id, p_clave, nullif(btrim(p_codigo), ''), p_product_id, nullif(btrim(p_descripcion), ''),
          nullif(btrim(p_presentacion), ''), coalesce(p_factor, 1), v_lote, p_vence, p_cantidad, auth_employee_id(), nullif(p_vineta, 0),
          v_srs->>'resultado', v_srs->>'registro', v_srs->>'nombre', (v_srs->>'consultado_at')::timestamptz,
          CASE WHEN v_srs IS NOT NULL THEN auth_employee_id() END, p_confirmado)
  ON CONFLICT (clave) DO NOTHING RETURNING id INTO v_id;
  RETURN v_id;
END $function$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_anotar(p_id bigint, p_clave uuid, p_codigo text, p_product_id integer, p_descripcion text, p_presentacion text, p_factor integer, p_lote text, p_vence date, p_cantidad integer, p_vineta numeric, p_srs jsonb, p_confirmado boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_anotar(p_id bigint, p_clave uuid, p_codigo text, p_product_id integer, p_descripcion text, p_presentacion text, p_factor integer, p_lote text, p_vence date, p_cantidad integer, p_vineta numeric, p_srs jsonb, p_confirmado boolean) TO authenticated, service_role;

DROP FUNCTION public.guardar_conteo_item(p_item_id uuid, p_fisico_cantidad integer, p_nota text, p_estado_item text);
CREATE OR REPLACE FUNCTION public.guardar_conteo_item(p_item_id uuid, p_fisico_cantidad integer, p_nota text DEFAULT NULL::text, p_estado_item text DEFAULT 'CONTADO'::text, p_compara boolean DEFAULT false, p_sumar_a timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ver boolean;
  v_item public.conteo_inventario_items%ROWTYPE;
  v_conteo public.conteos_inventario%ROWTYPE;
  v_live_sistema int4;
  v_diferencia int4;
  v_evento text;
BEGIN
  SELECT * INTO v_item FROM public.conteo_inventario_items WHERE id = p_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ITEM_NO_ENCONTRADO'; END IF;

  SELECT * INTO v_conteo FROM public.conteos_inventario WHERE id = v_item.conteo_id FOR KEY SHARE;
  IF v_conteo.status NOT IN ('BORRADOR','EN_PROGRESO') THEN
    RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE';
  END IF;

  IF NOT public.auth_has_module_permission('conteo_inventario', 'can_edit') THEN
    RAISE EXCEPTION 'SIN_PERMISO';
  END IF;
  IF public.auth_module_scope('conteo_inventario') != 'ALL' AND v_conteo.branch_id != public.auth_employee_branch_id() THEN
    RAISE EXCEPTION 'FUERA_DE_ALCANCE';
  END IF;
  IF p_estado_item NOT IN ('PENDIENTE','CONTADO','SIN_UBICAR') THEN
    RAISE EXCEPTION 'ESTADO_INVALIDO';
  END IF;

  -- Dos personas en el mismo renglón: antes la segunda borraba a la primera sin
  -- avisar. Con `p_compara` pregunta antes; `p_sumar_a` es la hora de lo que se vio.
  -- Quién ve la cifra del sistema.
  v_ver := public.conteo_puede_ver_sistema(v_conteo.id) OR public.conteo_puede_dirigir(v_conteo);

  IF p_compara OR p_sumar_a IS NOT NULL THEN
    SELECT * INTO v_item FROM public.conteo_inventario_items WHERE id = p_item_id FOR UPDATE;
    IF p_sumar_a IS NOT NULL AND p_fisico_cantidad IS NOT NULL AND v_item.fisico_cantidad IS NOT NULL
       AND v_item.contado_at = p_sumar_a THEN
      p_fisico_cantidad := p_fisico_cantidad + v_item.fisico_cantidad;
    ELSIF p_sumar_a IS NOT NULL AND v_item.contado_por IS NOT DISTINCT FROM public.auth_employee_id() AND v_item.contado_at > p_sumar_a THEN
      -- El reintento de una suma que sí entró: no se suma otra vez.
      RETURN jsonb_build_object('sistema_cantidad', CASE WHEN v_ver THEN v_item.sistema_cantidad END, 'diferencia', CASE WHEN v_ver THEN v_item.diferencia END, 'evento', 'SIN_CAMBIO', 'fisico', v_item.fisico_cantidad);
    ELSIF v_item.fisico_cantidad IS NOT NULL AND v_item.contado_por IS DISTINCT FROM public.auth_employee_id() THEN
      RAISE EXCEPTION 'YA_LO_CONTO_OTRA_PERSONA' USING DETAIL = json_build_object('quien', v_item.contado_por, 'cuando', v_item.contado_at,
        'cantidad', CASE WHEN v_ver THEN v_item.fisico_cantidad END)::text;
    END IF;
  END IF;

  -- Nada cambió: la línea queda EXACTAMENTE como estaba. Devolver lo guardado
  -- --no lo que diga inventory ahora-- es lo que evita que un click de más
  -- convierta una línea cuadrada en un faltante inventado.
  IF v_item.fisico_cantidad IS NOT DISTINCT FROM p_fisico_cantidad
     AND v_item.nota IS NOT DISTINCT FROM p_nota
     AND v_item.estado_item IS NOT DISTINCT FROM p_estado_item THEN
    RETURN jsonb_build_object(
      'sistema_cantidad', CASE WHEN v_ver THEN v_item.sistema_cantidad END,
      'diferencia', CASE WHEN v_ver THEN v_item.diferencia END,
      'evento', 'SIN_CAMBIO'
    );
  END IF;

  IF v_item.fisico_cantidad IS DISTINCT FROM p_fisico_cantidad
     AND EXISTS (SELECT 1 FROM public.conteo_anotaciones x WHERE x.item_id = p_item_id AND x.anulada_at IS NULL) THEN
    RAISE EXCEPTION 'CONTADO_POR_ZONAS';
  END IF;

  IF v_item.fisico_cantidad IS DISTINCT FROM p_fisico_cantidad THEN PERFORM public.conteo_cantidad_posible(p_fisico_cantidad, v_item.sistema_cantidad, true); END IF;

  IF v_conteo.fuente_sistema = 'HOJA' THEN
    v_live_sistema := COALESCE(v_item.sistema_inicial, v_item.sistema_cantidad);
  ELSIF v_item.es_agregado_manual THEN
    v_live_sistema := v_item.sistema_cantidad;
  ELSIF v_item.source_sync_key IS NOT NULL THEN
    SELECT COALESCE((SELECT cantidad FROM public.inventory WHERE sync_key = v_item.source_sync_key), 0)
    INTO v_live_sistema;
  ELSE
    SELECT COALESCE(sum(i.cantidad), 0)::int INTO v_live_sistema
    FROM public.inventory i
    JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id
    WHERE m.branch_id = v_conteo.branch_id
      AND i.erp_product_id = v_item.erp_product_id
      AND i.is_vencidos = v_item.is_vencidos
      AND v_item.grupo_key IN (
            public.conteo_grupo_key(i.erp_product_id, i.presentacion),
            'P:' || upper(btrim(COALESCE(i.presentacion, ''))))
      AND (v_conteo.modo = 'SIMPLE'
           OR (i.lote IS NOT DISTINCT FROM (CASE WHEN v_item.etiqueta_corregida THEN v_item.lote_sistema ELSE v_item.lote END)
               AND i.fecha_vencimiento IS NOT DISTINCT FROM (CASE WHEN v_item.etiqueta_corregida THEN v_item.vence_sistema ELSE v_item.fecha_vencimiento END)));
  END IF;

  v_diferencia := CASE WHEN p_fisico_cantidad IS NULL THEN NULL ELSE p_fisico_cantidad - v_live_sistema END;

  v_evento := CASE
    WHEN v_item.fisico_cantidad IS NULL AND p_fisico_cantidad IS NOT NULL THEN 'CAPTURA'
    WHEN v_item.fisico_cantidad IS NOT NULL AND p_fisico_cantidad IS NULL THEN 'BORRADO'
    ELSE 'EDICION'
  END;

  UPDATE public.conteo_inventario_items
  SET fisico_cantidad = p_fisico_cantidad,
      sistema_cantidad = v_live_sistema,
      diferencia = v_diferencia,
      estado_item = p_estado_item,
      nota = p_nota,
      contado_por = public.auth_employee_id(),
      contado_at = now()
  WHERE id = p_item_id;

  INSERT INTO public.conteo_inventario_item_history
    (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
  VALUES (p_item_id, p_fisico_cantidad, v_live_sistema, v_diferencia, p_estado_item, p_nota,
          public.auth_employee_id(), v_evento);

  RETURN jsonb_build_object('sistema_cantidad', CASE WHEN v_ver THEN v_live_sistema END, 'diferencia', CASE WHEN v_ver THEN v_diferencia END, 'evento', v_evento, 'fisico', p_fisico_cantidad);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.guardar_conteo_item(p_item_id uuid, p_fisico_cantidad integer, p_nota text, p_estado_item text, p_compara boolean, p_sumar_a timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guardar_conteo_item(p_item_id uuid, p_fisico_cantidad integer, p_nota text, p_estado_item text, p_compara boolean, p_sumar_a timestamp with time zone) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
