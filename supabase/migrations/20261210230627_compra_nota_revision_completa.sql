SET lock_timeout = '5s';

-- «Procesar» la nota de crédito con la revisión completa (2026-12-10, usuario:
-- «al procesar quiero que salga así como en cargar, que vea los productos …
-- y que ahí mismo se debe definir y solventar»).
--
-- 1. El cruce trae lo que la revisión muestra: el monto del renglón de la nota
--    (para comparar la suma con el total), la factura de cada producto erróneo
--    candidato y la de la compra que dejó el producto en vencidos.
-- 2. Resolver un renglón tiene ahora un núcleo que recibe a quién lo decidió:
--    lo usa la edge function al procesar la nota con lo que la persona eligió
--    en la revisión (la nota está tomada, en «procesando», y ahí la envoltura
--    se negaría). La envoltura para el navegador sigue igual.

-- jsonb-agg: agrega los renglones de UNA nota (13 en la 5058) y los erróneos de un código.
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
BEGIN
  SELECT erp_sucursal_id INTO v_bodega FROM public.erp_sucursal_map WHERE es_bodega ORDER BY branch_id LIMIT 1;

  FOR l IN SELECT * FROM jsonb_array_elements(coalesce(p_lineas, '[]'::jsonb)) LOOP
    v_cod  := btrim(coalesce(l->>'codigo', ''));
    v_lote := upper(btrim(coalesce(l->>'lote', '')));
    v_cant := nullif(l->>'cant', '')::numeric;
    v_pid := NULL; v_factor := NULL; v_unid := NULL; v_venc := NULL; v_bueno := NULL;
    v_carga := NULL; v_ren := NULL; v_doc := NULL;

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
      SELECT p.id INTO v_pid FROM public.products p WHERE v_cod <> '' AND p.codigo_barras = v_cod ORDER BY p.id LIMIT 1;
      -- La carga que trajo ese producto y ese lote (de ahí salen la
      -- presentación y la factura a la que se ata la salida).
      SELECT cc.id, (r.ord - 1)::int, cc.document_id, nullif(r.x->>'presentacion', '')::numeric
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
      v_row := v_row || jsonb_build_object('product_id', v_pid, 'unidades', v_unid,
                 'en_vencidos', coalesce(v_venc, 0), 'en_bodega', coalesce(v_bueno, 0),
                 'carga_id', v_carga, 'renglon', v_ren, 'compra_document_id', v_doc,
                 'compra_numero', (SELECT numero_control FROM public.purchase_dte_documents WHERE id = v_doc));
      IF coalesce(v_venc, 0) >= v_unid AND v_carga IS NOT NULL THEN
        v_row := v_row || jsonb_build_object('como', 'vencidos',
                   'motivo', 'Está en vencidos sin marcar como erróneo.');
      ELSIF coalesce(v_venc, 0) + coalesce(v_bueno, 0) > 0 THEN
        v_row := v_row || jsonb_build_object('como', 'en_bodega',
                   'motivo', CASE WHEN coalesce(v_venc, 0) > 0
                                  THEN 'En vencidos no está completo.'
                                  ELSE 'Está en Bodega como existencia buena: reclama al proveedor o confirma que viene refacturado.' END);
      ELSE
        v_row := v_row || jsonb_build_object('como', 'faltante_probable', 'motivo', 'No está en Bodega.');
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
           ELSE r END ORDER BY ord), '[]'::jsonb)
    INTO v_out
    FROM jsonb_array_elements(v_out) WITH ORDINALITY t(r, ord);
  RETURN v_out;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.compra_nota_cruce(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_cruce(text, jsonb) TO service_role;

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
  v_actor uuid := p_actor;
BEGIN
  SELECT * INTO v_a FROM public.compra_nota_auto WHERE document_id = p_doc FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa nota no está en la lista.'; END IF;
  SELECT * INTO v_n FROM public.purchase_dte_documents WHERE id = p_doc;

  SELECT t.r, (t.ord - 1)::int INTO v_r, v_idx
    FROM jsonb_array_elements(v_a.renglones) WITH ORDINALITY t(r, ord)
   WHERE (t.r->>'item')::int = p_item;
  IF v_r IS NULL THEN RAISE EXCEPTION 'Ese producto no está en la nota.'; END IF;
  IF v_r->>'como' IN ('auto', 'manual', 'faltante') THEN RAISE EXCEPTION 'Ese producto ya está resuelto.'; END IF;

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

CREATE OR REPLACE FUNCTION public.compra_nota_resolver(p_doc bigint, p_item integer, p_accion text, p_erroneo bigint DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
BEGIN
  IF NOT public.auth_can_edit_any(ARRAY['compras', 'cargar_compra']) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  PERFORM 1 FROM public.compra_nota_auto WHERE document_id = p_doc AND estado = 'procesando';
  IF FOUND THEN RAISE EXCEPTION 'La nota se está procesando: espera un momento.'; END IF;
  RETURN public.compra_nota_resolver_como(p_doc, p_item, p_accion, p_erroneo, public.auth_employee_id());
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_resolver(bigint, integer, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compra_nota_resolver(bigint, integer, text, bigint) TO authenticated, service_role;
