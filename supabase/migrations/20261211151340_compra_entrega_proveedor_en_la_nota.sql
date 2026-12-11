SET lock_timeout = '5s';

-- «Entregar al proveedor», segunda parte: la nota de crédito reconoce lo que
-- Bodega ya le entregó al proveedor (`compra_entrega_proveedor`, migración
-- anterior). El renglón queda «entregado»: se liga y no sale nada.

-- ── La nota: el cruce, ligar, resolver y el estado conocen la entrega ───────
-- jsonb-agg: agrega los renglones de UNA nota y los erróneos/entregas de un código.
CREATE OR REPLACE FUNCTION public.compra_nota_cruce(p_nit text, p_lineas jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public, extensions
AS $function$
DECLARE
  l jsonb;
  v_out jsonb := '[]'::jsonb;
  v_lote text; v_cant numeric; v_cod text;
  v_cands jsonb; v_exact bigint[]; v_cruz bigint[];
  v_pid integer; v_factor numeric; v_unid numeric; v_venc numeric; v_bueno numeric;
  v_bodega integer;
  v_carga bigint; v_ren integer; v_doc bigint;
  v_row jsonb;
  v_venc_otro numeric; v_bueno_otro numeric; v_lotes text;
  v_ents jsonb; v_ent_exact bigint[];
BEGIN
  SELECT erp_sucursal_id INTO v_bodega FROM public.erp_sucursal_map WHERE es_bodega ORDER BY branch_id LIMIT 1;

  FOR l IN SELECT * FROM jsonb_array_elements(coalesce(p_lineas, '[]'::jsonb)) LOOP
    v_cod  := btrim(coalesce(l->>'codigo', ''));
    v_lote := upper(btrim(coalesce(l->>'lote', '')));
    v_cant := nullif(l->>'cant', '')::numeric;
    v_pid := NULL; v_factor := NULL; v_unid := NULL; v_venc := NULL; v_bueno := NULL;
    v_carga := NULL; v_ren := NULL; v_doc := NULL;
    v_venc_otro := NULL; v_bueno_otro := NULL; v_lotes := NULL;

    WITH c AS (
      SELECT e.id, e.estado, e.unidades, upper(btrim(coalesce(e.numero_lote, ''))) AS lote,
             nullif(cc.revision->'renglones'->(e.renglon)->>'presentacion', '')::numeric AS factor,
             e.descripcion, fd.numero_control AS factura
        FROM public.compra_renglon_erroneo e
        LEFT JOIN public.compra_carga cc ON cc.id = e.compra_carga_id
        LEFT JOIN public.purchase_dte_documents fd ON fd.id = e.document_id
       WHERE e.emisor_nit = p_nit AND v_cod <> '' AND e.codigo_proveedor = v_cod
         AND e.estado IN ('en_vencidos', 'por_mover') AND e.nota_credito_document_id IS NULL
         AND e.nota_papel_id IS NULL
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'estado', estado, 'unidades', unidades,
                     'lote', lote, 'factor', factor, 'descripcion', descripcion, 'factura', factura) ORDER BY id), '[]'::jsonb),
           array_agg(id ORDER BY id) FILTER (WHERE v_lote <> '' AND lote = v_lote AND unidades = v_cant * factor),
           array_agg(id ORDER BY id) FILTER (WHERE (v_lote = '' OR lote <> v_lote) AND unidades = v_cant * factor)
      INTO v_cands, v_exact, v_cruz
      FROM c;

    v_row := jsonb_build_object('item', l->'item', 'codigo', v_cod, 'lote', v_lote, 'cant', v_cant,
                                'descripcion', l->>'descripcion', 'monto', l->'monto', 'candidatos', v_cands);

    IF cardinality(v_exact) = 1 THEN
      v_row := v_row || jsonb_build_object('como', 'auto', 'erroneo_id', v_exact[1]);
    ELSIF cardinality(v_exact) > 1 THEN
      v_row := v_row || jsonb_build_object('como', 'revisar', 'sugeridos', to_jsonb(v_exact),
                 'motivo', 'Hay varios productos iguales en vencidos.');
    ELSIF cardinality(v_cruz) >= 1 THEN
      v_row := v_row || jsonb_build_object('como', 'sugerido', 'sugeridos', to_jsonb(v_cruz),
                 'motivo', 'El lote no coincide.');
    ELSIF jsonb_array_length(v_cands) > 0 THEN
      v_row := v_row || jsonb_build_object('como', 'revisar',
                 'sugeridos', (SELECT jsonb_agg(x->'id') FROM jsonb_array_elements(v_cands) x),
                 'motivo', 'La cantidad no coincide.');
    ELSE
      -- Sin erróneo: ¿dónde está el producto?
      -- El código es del proveedor: primero lo que ya se confirmó al cargar
      -- (compra_producto_alias), después el código de barras.
      SELECT a.product_id, nullif(a.factor_proveedor, 0) INTO v_pid, v_factor
        FROM public.compra_producto_alias a
       WHERE a.emisor_nit = p_nit AND v_cod <> '' AND a.codigo_proveedor = v_cod
       ORDER BY a.veces_usado DESC NULLS LAST, a.id LIMIT 1;
      IF v_pid IS NULL THEN
        SELECT p.id INTO v_pid FROM public.products p WHERE v_cod <> '' AND p.codigo_barras = v_cod ORDER BY p.id LIMIT 1;
      END IF;
      -- ¿Se le entregó al proveedor antes de la nota? (Bodega lo descargó con
      -- «Entregar al proveedor» y quedó esperando esta nota.)
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', en.id, 'lote', en.lote, 'unidades', en.unidades,
                       'entregado_at', en.entregado_at, 'descripcion', en.descripcion) ORDER BY en.entregado_at), '[]'::jsonb),
             array_agg(en.id ORDER BY en.entregado_at) FILTER (
               WHERE en.unidades = v_cant * coalesce(v_factor, 1)
                 AND (v_lote = '' OR upper(btrim(coalesce(en.lote, ''))) IN (v_lote, '', 'GENERICO')))
        INTO v_ents, v_ent_exact
        FROM public.compra_entrega_proveedor en
       WHERE en.emisor_nit = p_nit AND en.estado = 'esperando_nota'
         AND (en.product_id = v_pid OR (v_cod <> '' AND en.codigo_proveedor = v_cod));
      IF cardinality(v_ent_exact) = 1 THEN
        v_out := v_out || jsonb_build_array(v_row || jsonb_build_object('como', 'entregado', 'entrega_id', v_ent_exact[1],
                   'entregas', v_ents, 'product_id', v_pid, 'unidades', v_cant * coalesce(v_factor, 1)));
        CONTINUE;
      ELSIF jsonb_array_length(v_ents) > 0 THEN
        v_out := v_out || jsonb_build_array(v_row || jsonb_build_object('como', 'entrega_revisar', 'entregas', v_ents,
                   'product_id', v_pid, 'unidades', v_cant * coalesce(v_factor, 1),
                   'motivo', CASE WHEN cardinality(v_ent_exact) > 1 THEN 'Se le entregó varias veces lo mismo: elige cuál acredita.'
                                  ELSE 'Se le entregó al proveedor, pero no cuadra exacto.' END));
        CONTINUE;
      END IF;
      -- La carga que trajo ese producto y ese lote (de ahí salen la
      -- presentación y la factura a la que se ata la salida).
      SELECT cc.id, (r.ord - 1)::int, cc.document_id, coalesce(nullif(r.x->>'presentacion', '')::numeric, v_factor)
        INTO v_carga, v_ren, v_doc, v_factor
        FROM public.compra_carga cc
        JOIN public.purchase_dte_documents d ON d.id = cc.document_id AND d.emisor_nit = p_nit
        CROSS JOIN LATERAL jsonb_array_elements(cc.revision->'renglones') WITH ORDINALITY r(x, ord)
       WHERE cc.estado = 'verificada' AND cc.created_at > now() - interval '180 days'
         AND r.x->>'codigo_proveedor' = v_cod
         AND (v_lote = '' OR upper(btrim(coalesce(r.x->'linea'->>'numero_lote', ''))) = v_lote)
       ORDER BY cc.created_at DESC
       LIMIT 1;
      v_unid := v_cant * coalesce(v_factor, 1);
      IF v_pid IS NOT NULL AND v_lote <> '' THEN
        SELECT sum(cantidad) FILTER (WHERE is_vencidos), sum(cantidad) FILTER (WHERE NOT is_vencidos)
          INTO v_venc, v_bueno
          FROM public.inventory
         WHERE erp_sucursal_id = v_bodega AND erp_product_id = v_pid AND upper(btrim(coalesce(lote, ''))) = v_lote;
      END IF;
      -- Lo que hay del producto en otros lotes (o sin lote: GENERICO).
      IF v_pid IS NOT NULL THEN
        SELECT sum(cantidad) FILTER (WHERE is_vencidos), sum(cantidad) FILTER (WHERE NOT is_vencidos),
               string_agg(DISTINCT lote, ', ')
          INTO v_venc_otro, v_bueno_otro, v_lotes
          FROM public.inventory
         WHERE erp_sucursal_id = v_bodega AND erp_product_id = v_pid AND cantidad > 0
           AND (v_lote = '' OR upper(btrim(coalesce(lote, ''))) <> v_lote);
      END IF;
      v_row := v_row || jsonb_build_object('product_id', v_pid, 'unidades', v_unid,
                 'en_vencidos', coalesce(v_venc, 0), 'en_bodega', coalesce(v_bueno, 0),
                 'carga_id', v_carga, 'renglon', v_ren, 'compra_document_id', v_doc,
                 'compra_numero', (SELECT numero_control FROM public.purchase_dte_documents WHERE id = v_doc),
                 'otro_lote_vencidos', coalesce(v_venc_otro, 0), 'otro_lote_bodega', coalesce(v_bueno_otro, 0), 'otros_lotes', v_lotes);
      IF coalesce(v_venc, 0) >= v_unid AND v_carga IS NOT NULL THEN
        v_row := v_row || jsonb_build_object('como', 'vencidos',
                   'motivo', 'Está en vencidos sin marcar como erróneo.');
      ELSIF coalesce(v_venc, 0) + coalesce(v_bueno, 0) > 0 THEN
        v_row := v_row || jsonb_build_object('como', 'en_bodega',
                   'motivo', CASE WHEN coalesce(v_venc, 0) > 0
                                  THEN 'En vencidos no está completo.'
                                  ELSE 'Está en Bodega como existencia buena: reclama al proveedor o confirma que viene refacturado.' END);
      ELSIF coalesce(v_venc_otro, 0) + coalesce(v_bueno_otro, 0) > 0 THEN
        v_row := v_row || jsonb_build_object('como', 'en_bodega',
                   'motivo', 'Ese lote no está en Bodega. Del producto hay '
                             || CASE WHEN coalesce(v_bueno_otro, 0) > 0 THEN trim_scale(v_bueno_otro) || ' como existencia buena' ELSE '' END
                             || CASE WHEN coalesce(v_bueno_otro, 0) > 0 AND coalesce(v_venc_otro, 0) > 0 THEN ' y ' ELSE '' END
                             || CASE WHEN coalesce(v_venc_otro, 0) > 0 THEN trim_scale(v_venc_otro) || ' en vencidos' ELSE '' END
                             || ' (lote ' || coalesce(v_lotes, '—') || ').');
      ELSE
        v_row := v_row || jsonb_build_object('como', 'faltante_probable',
                   'motivo', CASE WHEN v_pid IS NULL THEN 'No se reconoce el producto.' ELSE 'No está en Bodega.' END);
      END IF;
    END IF;
    v_out := v_out || jsonb_build_array(v_row);
  END LOOP;

  -- Un mismo erróneo no se liga solo a dos renglones.
  SELECT coalesce(jsonb_agg(CASE
           WHEN r->>'como' = 'auto' AND (SELECT count(*) FROM jsonb_array_elements(v_out) o
                                          WHERE o->>'como' = 'auto' AND o->>'erroneo_id' = r->>'erroneo_id') > 1
           THEN (r - 'erroneo_id') || jsonb_build_object('como', 'revisar', 'sugeridos', jsonb_build_array(r->'erroneo_id'),
                                                        'motivo', 'Otro renglón de la nota apunta al mismo producto.')
           WHEN r->>'como' = 'entregado' AND (SELECT count(*) FROM jsonb_array_elements(v_out) o
                                               WHERE o->>'como' = 'entregado' AND o->>'entrega_id' = r->>'entrega_id') > 1
           THEN (r - 'entrega_id') || jsonb_build_object('como', 'entrega_revisar',
                                                        'motivo', 'Otro renglón de la nota apunta a la misma entrega.')
           ELSE r END ORDER BY ord), '[]'::jsonb)
    INTO v_out
    FROM jsonb_array_elements(v_out) WITH ORDINALITY t(r, ord);
  RETURN v_out;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.compra_nota_cruce(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_cruce(text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.compra_nota_auto_ligar(p_doc bigint, p_renglones jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_out jsonb := '[]'::jsonb;
  r jsonb;
  v_n integer;
BEGIN
  PERFORM 1 FROM public.compra_nota_auto WHERE document_id = p_doc AND estado = 'procesando' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'La nota no está en proceso.'; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(p_renglones) LOOP
    IF r->>'como' = 'auto' THEN
      UPDATE public.compra_renglon_erroneo
         SET nota_credito_document_id = p_doc, estado = 'con_nota', updated_at = now()
       WHERE id = (r->>'erroneo_id')::bigint
         AND estado IN ('en_vencidos', 'por_mover')
         AND nota_credito_document_id IS NULL AND nota_papel_id IS NULL;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN
        r := (r - 'erroneo_id') || jsonb_build_object('como', 'revisar', 'sugeridos', jsonb_build_array(r->'erroneo_id'),
                                                     'motivo', 'Cambió mientras se procesaba la nota.');
      END IF;
    END IF;
    IF r->>'como' = 'entregado' THEN
      UPDATE public.compra_entrega_proveedor
         SET nota_credito_document_id = p_doc, estado = 'con_nota', ligado_at = now(), updated_at = now()
       WHERE id = (r->>'entrega_id')::bigint AND estado = 'esperando_nota';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN
        r := (r - 'entrega_id') || jsonb_build_object('como', 'entrega_revisar', 'motivo', 'Cambió mientras se procesaba la nota.');
      END IF;
    END IF;
    v_out := v_out || jsonb_build_array(r);
  END LOOP;
  UPDATE public.compra_nota_auto SET renglones = v_out, updated_at = now() WHERE document_id = p_doc;
  RETURN v_out;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.compra_nota_auto_ligar(bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_auto_ligar(bigint, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.compra_nota_resolver_como(p_doc bigint, p_item integer, p_accion text, p_erroneo bigint, p_actor uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_a public.compra_nota_auto;
  v_n public.purchase_dte_documents;
  v_r jsonb; v_idx integer;
  v_e public.compra_renglon_erroneo;
  v_cc public.compra_carga;
  v_x jsonb;
  v_id bigint;
  v_en public.compra_entrega_proveedor;
  v_actor uuid := p_actor;
BEGIN
  SELECT * INTO v_a FROM public.compra_nota_auto WHERE document_id = p_doc FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa nota no está en la lista.'; END IF;
  SELECT * INTO v_n FROM public.purchase_dte_documents WHERE id = p_doc;

  SELECT t.r, (t.ord - 1)::int INTO v_r, v_idx
    FROM jsonb_array_elements(v_a.renglones) WITH ORDINALITY t(r, ord)
   WHERE (t.r->>'item')::int = p_item;
  IF v_r IS NULL THEN RAISE EXCEPTION 'Ese producto no está en la nota.'; END IF;
  IF v_r->>'como' IN ('auto', 'manual', 'faltante', 'entregado') THEN RAISE EXCEPTION 'Ese producto ya está resuelto.'; END IF;

  IF p_accion = 'faltante' THEN
    v_r := v_r || jsonb_build_object('como', 'faltante', 'resuelto_por', v_actor, 'resuelto_at', now());

  ELSIF p_accion = 'erroneo' THEN
    SELECT * INTO v_e FROM public.compra_renglon_erroneo WHERE id = p_erroneo FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ese producto no existe.'; END IF;
    IF v_e.emisor_nit IS DISTINCT FROM v_n.emisor_nit THEN RAISE EXCEPTION 'Ese producto es de otro proveedor.'; END IF;
    IF v_e.estado NOT IN ('en_vencidos', 'por_mover') OR v_e.nota_credito_document_id IS NOT NULL OR v_e.nota_papel_id IS NOT NULL THEN
      RAISE EXCEPTION 'Ese producto ya tiene nota o ya salió.';
    END IF;
    UPDATE public.compra_renglon_erroneo SET nota_credito_document_id = p_doc, estado = 'con_nota', updated_at = now() WHERE id = p_erroneo;
    v_r := v_r || jsonb_build_object('como', 'manual', 'erroneo_id', p_erroneo, 'resuelto_por', v_actor, 'resuelto_at', now());

  ELSIF p_accion = 'entrega' THEN
    -- Lo que Bodega ya le entregó al proveedor: no sale nada, se liga.
    SELECT * INTO v_en FROM public.compra_entrega_proveedor WHERE id = p_erroneo FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Esa entrega no existe.'; END IF;
    IF v_en.emisor_nit IS DISTINCT FROM v_n.emisor_nit THEN RAISE EXCEPTION 'Esa entrega es de otro proveedor.'; END IF;
    IF v_en.estado <> 'esperando_nota' THEN RAISE EXCEPTION 'Esa entrega ya tiene su nota.'; END IF;
    UPDATE public.compra_entrega_proveedor
       SET nota_credito_document_id = p_doc, estado = 'con_nota', ligado_at = now(), updated_at = now()
     WHERE id = p_erroneo;
    v_r := v_r || jsonb_build_object('como', 'entregado', 'entrega_id', p_erroneo, 'resuelto_por', v_actor, 'resuelto_at', now());

  ELSIF p_accion = 'vencidos' THEN
    IF v_r->>'como' <> 'vencidos' THEN RAISE EXCEPTION 'Ese producto no está en vencidos.'; END IF;
    SELECT * INTO v_cc FROM public.compra_carga WHERE id = (v_r->>'carga_id')::bigint;
    IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró la compra de ese producto.'; END IF;
    v_x := v_cc.revision->'renglones'->((v_r->>'renglon')::int);
    INSERT INTO public.compra_renglon_erroneo (
      compra_carga_id, document_id, renglon, emisor_nit, emisor_nombre, descripcion, codigo_proveedor,
      product_id, es_generico, unidades, costo_unitario, erp_compra_id, estado, nota_credito_document_id,
      marcado_por, en_vencidos_at, numero_lote, motivo)
    VALUES (
      v_cc.id, v_cc.document_id, (v_r->>'renglon')::int, v_n.emisor_nit, v_n.emisor_nombre,
      coalesce(v_r->>'descripcion', v_x->>'descripcion'), v_r->>'codigo',
      (v_r->>'product_id')::int, false, (v_r->>'unidades')::numeric,
      nullif(v_x->'linea'->>'compra_fin', '')::numeric / greatest(coalesce(nullif(v_x->>'presentacion', '')::numeric, 1), 1),
      v_cc.erp_compra_id, 'con_nota', p_doc, v_actor, now(), v_r->>'lote', 'Nota de crédito: estaba en vencidos')
    RETURNING id INTO v_id;
    v_r := v_r || jsonb_build_object('como', 'manual', 'erroneo_id', v_id, 'desde_vencidos', true,
                                     'resuelto_por', v_actor, 'resuelto_at', now());
    p_erroneo := v_id;
  ELSE
    RAISE EXCEPTION 'Acción desconocida.';
  END IF;

  UPDATE public.compra_nota_auto
     SET renglones = jsonb_set(renglones, ARRAY[v_idx::text], v_r), updated_at = now()
   WHERE document_id = p_doc;

  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_actor, 'COMPRA_NOTA_RESOLVER', p_doc::text,
          jsonb_build_object('nota', v_n.numero_control, 'item', p_item, 'accion', p_accion,
                             'erroneo_id', p_erroneo, 'producto', v_r->>'descripcion'), 'ADMIN_PANEL');
  RETURN p_erroneo;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_resolver_como(bigint, integer, text, bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_resolver_como(bigint, integer, text, bigint, uuid) TO service_role;

-- jsonb-agg: los renglones de UNA nota (un puñado de filas).
CREATE OR REPLACE FUNCTION public.compra_nota_auto_estado(p_doc bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
  WITH a AS (
    SELECT * FROM public.compra_nota_auto WHERE document_id = p_doc
  ), x AS (
    SELECT t.r, t.ord, e.estado AS eestado, e.nota AS enota, e.descripcion AS edesc,
           (t.r->>'como' IN ('faltante', 'entregado') OR coalesce(e.estado = 'salio', false)) AS resuelto
      FROM a CROSS JOIN LATERAL jsonb_array_elements(a.renglones) WITH ORDINALITY t(r, ord)
      LEFT JOIN public.compra_renglon_erroneo e ON e.id = nullif(t.r->>'erroneo_id', '')::bigint
  )
  SELECT jsonb_build_object(
    'document_id', a.document_id, 'numero_control', d.numero_control, 'proveedor', d.emisor_nombre,
    'monto_total', d.monto_total, 'total_iva', d.total_iva, 'fecha_emision', d.fecha_emision,
    'estado', a.estado, 'detalle', a.detalle, 'created_at', a.created_at,
    'total', (SELECT count(*) FROM x),
    'resueltos', (SELECT count(*) FROM x WHERE x.resuelto),
    'reposicion', public.compra_nota_reposicion(a.document_id),
    'renglones', (SELECT coalesce(jsonb_agg(x.r || jsonb_build_object('resuelto', x.resuelto,
                    'erroneo_estado', x.eestado, 'erroneo_nota', x.enota, 'erroneo_descripcion', x.edesc)
                    ORDER BY x.ord), '[]'::jsonb) FROM x))
    FROM a JOIN public.purchase_dte_documents d ON d.id = a.document_id;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_auto_estado(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_auto_estado(bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.get_compra_notas_sin_procesar()
RETURNS json
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
BEGIN
  IF NOT ((SELECT public.auth_has_module_permission('cargar_compra', 'can_view'))
       OR (SELECT public.auth_has_module_permission('compras', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
             'id', d.id, 'numero_control', d.numero_control, 'proveedor', d.emisor_nombre,
             'monto_total', d.monto_total, 'total_iva', d.total_iva, 'fecha_emision', d.fecha_emision,
             'reposicion', public.compra_nota_reposicion(d.id)) ORDER BY d.created_at DESC), '[]'::json)
      FROM public.purchase_dte_documents d
     WHERE d.tipo_dte = '05' AND NOT coalesce(d.invalidado, false)
       AND d.created_at > now() - interval '30 days'
       AND NOT EXISTS (SELECT 1 FROM public.compra_nota_auto a WHERE a.document_id = d.id)
       AND NOT EXISTS (SELECT 1 FROM public.compra_renglon_erroneo e WHERE e.nota_credito_document_id = d.id)
       AND (EXISTS (SELECT 1 FROM public.compra_renglon_erroneo e
                     WHERE e.emisor_nit = d.emisor_nit AND e.estado IN ('en_vencidos', 'por_mover')
                       AND e.nota_credito_document_id IS NULL AND e.nota_papel_id IS NULL)
            OR EXISTS (SELECT 1 FROM public.compra_entrega_proveedor en
                     WHERE en.emisor_nit = d.emisor_nit AND en.estado = 'esperando_nota')));
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_compra_notas_sin_procesar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_compra_notas_sin_procesar() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.compra_notas_por_procesar()
RETURNS SETOF bigint
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $function$
  SELECT d.id
    FROM public.purchase_dte_documents d
   WHERE d.tipo_dte = '05' AND NOT coalesce(d.invalidado, false)
     AND d.created_at >= '2026-12-10 23:00:00+00'
     AND d.created_at > now() - interval '15 days'
     AND NOT EXISTS (SELECT 1 FROM public.compra_nota_auto a WHERE a.document_id = d.id)
     AND (EXISTS (SELECT 1 FROM public.compra_renglon_erroneo e
                   WHERE e.emisor_nit = d.emisor_nit AND e.estado IN ('en_vencidos', 'por_mover')
                     AND e.nota_credito_document_id IS NULL AND e.nota_papel_id IS NULL)
          OR EXISTS (SELECT 1 FROM public.compra_entrega_proveedor en
                   WHERE en.emisor_nit = d.emisor_nit AND en.estado = 'esperando_nota'))
   ORDER BY d.created_at
   LIMIT 5;
$function$;
