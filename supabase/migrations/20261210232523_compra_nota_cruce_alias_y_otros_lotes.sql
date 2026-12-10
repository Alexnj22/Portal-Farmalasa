SET lock_timeout = '5s';

-- La revisión de la nota 6821 de Nueva San Carlos (2026-12-10) decía «No está
-- en Bodega» de un hilo dental que sí está: 7 unidades como existencia buena,
-- lote GENERICO. Tres cosas:
-- 1. El código de la nota (COPA0055) es del proveedor, no de barras: el
--    producto se busca primero en lo ya confirmado al cargar
--    (compra_producto_alias), con su factor.
-- 2. Si el lote de la nota no está, se mira el producto en otros lotes y se
--    dice cuánto hay y dónde, en vez de darlo por faltante.
-- 3. La revisión compara la suma de los productos (sin IVA) contra el total
--    menos el IVA: la nota y su lista traen `total_iva`.

-- jsonb-agg: agrega los renglones de UNA nota y los erróneos de un código.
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
           ELSE r END ORDER BY ord), '[]'::jsonb)
    INTO v_out
    FROM jsonb_array_elements(v_out) WITH ORDINALITY t(r, ord);
  RETURN v_out;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.compra_nota_cruce(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_cruce(text, jsonb) TO service_role;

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
           (t.r->>'como' = 'faltante' OR coalesce(e.estado = 'salio', false)) AS resuelto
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
       AND EXISTS (SELECT 1 FROM public.compra_renglon_erroneo e
                    WHERE e.emisor_nit = d.emisor_nit AND e.estado IN ('en_vencidos', 'por_mover')
                      AND e.nota_credito_document_id IS NULL AND e.nota_papel_id IS NULL));
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_compra_notas_sin_procesar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_compra_notas_sin_procesar() TO authenticated, service_role;
