-- La nota de crédito saca TODO lo que acredita, mirando primero dónde está
-- (2026-12-12, usuario: «si la nota dice 3, debe sacar 3 … o confirmar que no
-- estén ya los 3 ahí»). Medido en las notas 5079 y 5080: Bodega YA había pasado
-- a mano lo que faltaba (Dextrodel 3 de 3, Tapazol 9 de 9, OTIK), y la revisión
-- no lo sabía. Sacarlo del estante a ciegas habría descontado dos veces.
-- 1. 'erroneo_completar': en vencidos hay menos MARCADO que en la nota; liga lo
--    marcado y crea una parte con lo que falta. De dónde sale esa parte lo
--    decide `cargar-compra-erp` leyendo vencidos en vivo: si está ahí, de ahí;
--    si no, del estante y sólo si la persona lo eligió (`sale_del_estante`).
-- 2. Al partir, si el resto ya volvió al estante (Electrolit: 12 de 14), el
--    resto se cierra en vez de quedar esperando una nota que no va a llegar.
-- 3. La revisión recibe cuánto hay en vencidos y en el estante.
SET lock_timeout = '5s';

ALTER TABLE public.compra_renglon_erroneo ADD COLUMN IF NOT EXISTS sale_del_estante boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.compra_renglon_erroneo.sale_del_estante IS
  'Su salida por nota de crédito se descarga del estante de Bodega y no de vencidos (no llegó a vencidos, o completa lo que la nota acredita).';

CREATE OR REPLACE FUNCTION public.compra_nota_resolver_como(p_doc bigint, p_item integer, p_accion text, p_erroneo bigint, p_actor uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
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
  v_u numeric;
  v_partido boolean := false;
  v_m public.bodega_a_vencidos;
  v_volvio boolean := false;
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

  ELSIF p_accion IN ('erroneo', 'erroneo_completar') THEN
    SELECT * INTO v_e FROM public.compra_renglon_erroneo WHERE id = p_erroneo FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ese producto no existe.'; END IF;
    IF v_e.emisor_nit IS DISTINCT FROM v_n.emisor_nit THEN RAISE EXCEPTION 'Ese producto es de otro proveedor.'; END IF;
    IF v_e.estado NOT IN ('en_vencidos', 'por_mover') OR v_e.nota_credito_document_id IS NOT NULL OR v_e.nota_papel_id IS NOT NULL THEN
      RAISE EXCEPTION 'Ese producto ya tiene nota o ya salió.';
    END IF;
    -- Las unidades que acredita la nota: las del renglón, o su cantidad por
    -- el factor con que se cruzó ese producto.
    v_u := coalesce(nullif(v_r->>'unidades', '')::numeric,
                    nullif(v_r->>'cant', '')::numeric * coalesce((
                      SELECT nullif(c->>'factor', '')::numeric FROM jsonb_array_elements(coalesce(v_r->'candidatos', '[]'::jsonb)) c
                       WHERE (c->>'id')::bigint = p_erroneo LIMIT 1), 1));
    IF p_accion = 'erroneo_completar' THEN
      -- Hay menos marcado de lo que acredita la nota: se crea una parte con lo
      -- que falta, SIN ubicación. No puede salir hasta que el servidor la
      -- encuentre en vencidos o la persona autorice sacarla del estante.
      IF v_u IS NULL OR v_u <= v_e.unidades THEN RAISE EXCEPTION 'En vencidos ya está todo lo que acredita la nota.'; END IF;
      UPDATE public.compra_renglon_erroneo SET nota_credito_document_id = p_doc, estado = 'con_nota', updated_at = now() WHERE id = p_erroneo;
      INSERT INTO public.compra_renglon_erroneo (
        compra_carga_id, document_id, renglon, parte, emisor_nit, emisor_nombre, descripcion, codigo_proveedor,
        product_id, es_generico, unidades, costo_unitario, erp_compra_id, estado,
        nota_credito_document_id, marcado_por, manual_id, numero_lote, motivo)
      SELECT e.compra_carga_id, e.document_id, e.renglon,
             (SELECT coalesce(max(x.parte), 0) + 1 FROM public.compra_renglon_erroneo x
               WHERE x.compra_carga_id IS NOT DISTINCT FROM e.compra_carga_id AND x.renglon = e.renglon),
             e.emisor_nit, e.emisor_nombre, e.descripcion, e.codigo_proveedor,
             e.product_id, e.es_generico, v_u - v_e.unidades, e.costo_unitario, e.erp_compra_id, 'con_nota',
             p_doc, v_actor, e.manual_id, e.numero_lote, e.motivo
        FROM public.compra_renglon_erroneo e WHERE e.id = p_erroneo
      RETURNING id INTO v_id;
      v_r := v_r || jsonb_build_object('como', 'manual', 'erroneo_id', p_erroneo, 'erroneo_extra_id', v_id,
                                       'completa', v_u - v_e.unidades, 'resuelto_por', v_actor, 'resuelto_at', now());
      v_partido := true;
    ELSIF v_u IS NOT NULL AND v_u > 0 AND v_e.unidades > v_u THEN
      -- Se parte: sale lo de la nota, el resto se queda esperando la suya.
      INSERT INTO public.compra_renglon_erroneo (
        compra_carga_id, document_id, renglon, parte, emisor_nit, emisor_nombre, descripcion, codigo_proveedor,
        product_id, es_generico, unidades, costo_unitario, erp_compra_id, estado, erp_traslado_id, nota,
        nota_credito_document_id, marcado_por, manual_id, en_vencidos_at, numero_lote, motivo)
      SELECT e.compra_carga_id, e.document_id, e.renglon,
             (SELECT coalesce(max(x.parte), 0) + 1 FROM public.compra_renglon_erroneo x
               WHERE x.compra_carga_id IS NOT DISTINCT FROM e.compra_carga_id AND x.renglon = e.renglon),
             e.emisor_nit, e.emisor_nombre, e.descripcion, e.codigo_proveedor,
             e.product_id, e.es_generico, v_u, e.costo_unitario, e.erp_compra_id, 'con_nota', e.erp_traslado_id, e.nota,
             p_doc, e.marcado_por, e.manual_id, e.en_vencidos_at, e.numero_lote, e.motivo
        FROM public.compra_renglon_erroneo e WHERE e.id = p_erroneo
      RETURNING id INTO v_id;
      -- Si el resto ya volvió al estante, no queda nada esperando nota.
      SELECT * INTO v_m FROM public.bodega_a_vencidos b
       WHERE b.sentido = 'al_estante' AND b.estado = 'devuelto' AND b.erp_product_id = v_e.product_id
         AND b.lote IS NOT DISTINCT FROM v_e.numero_lote AND b.created_at > v_e.en_vencidos_at
         AND b.unidades = v_e.unidades - v_u
       ORDER BY b.created_at DESC LIMIT 1;
      v_volvio := FOUND;
      UPDATE public.compra_renglon_erroneo
         SET unidades = unidades - v_u, updated_at = now(),
             estado = CASE WHEN v_volvio THEN 'deshecho' ELSE estado END,
             deshecho_traslado_id = CASE WHEN v_volvio THEN v_m.erp_traslado_id ELSE deshecho_traslado_id END,
             deshecho_at = CASE WHEN v_volvio THEN v_m.created_at ELSE deshecho_at END,
             deshecho_por = CASE WHEN v_volvio THEN v_m.hecho_por ELSE deshecho_por END
       WHERE id = p_erroneo;
      v_r := v_r || jsonb_build_object('como', 'manual', 'erroneo_id', v_id, 'partido_de', p_erroneo,
                                       'quedan', CASE WHEN v_volvio THEN 0 ELSE v_e.unidades - v_u END,
                                       'volvieron', CASE WHEN v_volvio THEN v_e.unidades - v_u ELSE 0 END, 'resuelto_por', v_actor, 'resuelto_at', now());
      p_erroneo := v_id;
      v_partido := true;
    ELSE
      UPDATE public.compra_renglon_erroneo SET nota_credito_document_id = p_doc, estado = 'con_nota', updated_at = now() WHERE id = p_erroneo;
      v_r := v_r || jsonb_build_object('como', 'manual', 'erroneo_id', p_erroneo, 'resuelto_por', v_actor, 'resuelto_at', now());
    END IF;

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
                             'erroneo_id', p_erroneo, 'producto', v_r->>'descripcion',
                             'partido', v_partido, 'unidades', v_u), 'ADMIN_PANEL');
  RETURN p_erroneo;
END;
$function$;


-- Dónde está un erróneo, según la última lectura de existencias: lo que hay en
-- vencidos, lo LIBRE ahí (sin lo que ya es de otros erróneos), lo del estante y
-- lo que volvió. Es para mostrar y sugerir: quien saca vuelve a leer en vivo.
CREATE OR REPLACE FUNCTION public.compra_erroneo_existencia(p_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_build_object(
           'vencidos', i.venc, 'estante', i.est,
           'libre', greatest(0, i.venc - coalesce((
              SELECT sum(o.unidades) FROM public.compra_renglon_erroneo o
               WHERE o.product_id = e.product_id AND o.id <> e.id AND o.en_vencidos_at IS NOT NULL
                 AND (e.numero_lote IS NULL OR o.numero_lote IS NULL OR o.numero_lote = e.numero_lote)
                 AND o.estado IN ('en_vencidos', 'con_nota', 'saliendo', 'sin_verificar')), 0)
              - CASE WHEN e.en_vencidos_at IS NOT NULL THEN e.unidades ELSE 0 END),
           'volvieron', coalesce((
              SELECT sum(b.unidades) FROM public.bodega_a_vencidos b
               WHERE b.sentido = 'al_estante' AND b.estado = 'devuelto' AND b.erp_product_id = e.product_id
                 AND b.lote IS NOT DISTINCT FROM e.numero_lote AND b.created_at > e.en_vencidos_at), 0))
    FROM public.compra_renglon_erroneo e
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(inv.cantidad * coalesce(public.factor_de_detalle(inv.detalle), 1)) FILTER (WHERE inv.is_vencidos), 0) AS venc,
             coalesce(sum(inv.cantidad * coalesce(public.factor_de_detalle(inv.detalle), 1)) FILTER (WHERE NOT inv.is_vencidos), 0) AS est
        FROM public.inventory inv
       WHERE inv.erp_product_id = e.product_id AND inv.cantidad > 0
         AND inv.erp_sucursal_id = (SELECT m.erp_sucursal_id FROM public.erp_sucursal_map m WHERE m.es_bodega LIMIT 1)
         AND (e.numero_lote IS NULL OR inv.lote = e.numero_lote)
    ) i
   WHERE e.id = p_id;
$function$;
REVOKE EXECUTE ON FUNCTION public.compra_erroneo_existencia(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_erroneo_existencia(bigint) TO service_role;

-- jsonb-agg: los renglones de UNA nota (un puñado de filas).
CREATE OR REPLACE FUNCTION public.compra_nota_existencias(p_renglones jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(jsonb_object_agg(q.id, public.compra_erroneo_existencia(q.id)), '{}'::jsonb)
    FROM (
      SELECT DISTINCT e.id
        FROM jsonb_array_elements(coalesce(p_renglones, '[]'::jsonb)) r
        CROSS JOIN LATERAL (
          SELECT nullif(r->>'erroneo_id', '')::bigint AS id WHERE coalesce(r->>'como', '') IN ('auto', 'manual')
          UNION ALL SELECT nullif(r->>'erroneo_extra_id', '')::bigint
          UNION ALL SELECT (c->>'id')::bigint FROM jsonb_array_elements(coalesce(r->'candidatos', '[]'::jsonb)) c
                     WHERE coalesce(r->>'como', '') NOT IN ('auto', 'manual', 'faltante', 'entregado')
        ) k
        JOIN public.compra_renglon_erroneo e ON e.id = k.id AND e.estado IN ('por_mover', 'en_vencidos', 'con_nota')
    ) q;
$function$;
REVOKE EXECUTE ON FUNCTION public.compra_nota_existencias(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_existencias(jsonb) TO service_role;

-- La revisión necesita saber si el producto ya está en vencidos, si sale del
-- estante, y el estado de la parte que completa (resuelto = salió todo).
-- jsonb-agg: los renglones de UNA nota (un puñado de filas).
CREATE OR REPLACE FUNCTION public.compra_nota_auto_estado(p_doc bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH a AS (
    SELECT * FROM public.compra_nota_auto WHERE document_id = p_doc
  ), x AS (
    SELECT t.r, t.ord, e.estado AS eestado, e.nota AS enota, e.descripcion AS edesc,
           e.en_vencidos_at IS NOT NULL AS evenc, coalesce(e.sale_del_estante, false) AS eestante,
           e2.estado AS xestado, e2.nota AS xnota, e2.en_vencidos_at IS NOT NULL AS xvenc,
           coalesce(e2.sale_del_estante, false) AS xestante,
           (t.r->>'como' IN ('faltante', 'entregado')
             OR (coalesce(e.estado = 'salio', false) AND (e2.id IS NULL OR e2.estado = 'salio'))) AS resuelto
      FROM a CROSS JOIN LATERAL jsonb_array_elements(a.renglones) WITH ORDINALITY t(r, ord)
      LEFT JOIN public.compra_renglon_erroneo e ON e.id = nullif(t.r->>'erroneo_id', '')::bigint
      LEFT JOIN public.compra_renglon_erroneo e2 ON e2.id = nullif(t.r->>'erroneo_extra_id', '')::bigint
  )
  SELECT jsonb_build_object(
    'document_id', a.document_id, 'numero_control', d.numero_control, 'proveedor', d.emisor_nombre,
    'monto_total', d.monto_total, 'total_iva', d.total_iva, 'fecha_emision', d.fecha_emision,
    'estado', a.estado, 'detalle', a.detalle, 'created_at', a.created_at,
    'total', (SELECT count(*) FROM x),
    'resueltos', (SELECT count(*) FROM x WHERE x.resuelto),
    'reposicion', public.compra_nota_reposicion(a.document_id),
    'existencias', public.compra_nota_existencias(a.renglones),
    'renglones', (SELECT coalesce(jsonb_agg(x.r || jsonb_build_object('resuelto', x.resuelto,
                    'erroneo_estado', x.eestado, 'erroneo_nota', x.enota, 'erroneo_descripcion', x.edesc,
                    'erroneo_en_vencidos', x.evenc, 'erroneo_del_estante', x.eestante,
                    'extra_estado', x.xestado, 'extra_nota', x.xnota,
                    'extra_en_vencidos', x.xvenc, 'extra_del_estante', x.xestante)
                    ORDER BY x.ord), '[]'::jsonb) FROM x))
    FROM a JOIN public.purchase_dte_documents d ON d.id = a.document_id;
$function$;
