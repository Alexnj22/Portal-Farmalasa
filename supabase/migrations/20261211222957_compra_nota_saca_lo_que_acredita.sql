-- La nota de crédito saca lo que ella acredita, no todo lo marcado (2026-12-11).
-- La nota 5080 de COFARSAL acreditaba 2 Electrolit y en vencidos había 14 de la
-- misma compra: elegirlos sacaba las 14. Ahora, si lo marcado pasa lo que dice
-- la nota, se parte: una parte con las unidades de la nota se liga y sale; el
-- resto se queda en vencidos esperando su nota. `parte` distingue las partes del
-- mismo renglón de la compra (0 = el original, el que reescribe la carga).
SET lock_timeout = '5s';

ALTER TABLE public.compra_renglon_erroneo ADD COLUMN IF NOT EXISTS parte smallint NOT NULL DEFAULT 0;
ALTER TABLE public.compra_renglon_erroneo DROP CONSTRAINT IF EXISTS compra_renglon_erroneo_compra_carga_id_renglon_key;
ALTER TABLE public.compra_renglon_erroneo ADD CONSTRAINT compra_renglon_erroneo_carga_renglon_parte_key UNIQUE (compra_carga_id, renglon, parte);
COMMENT ON COLUMN public.compra_renglon_erroneo.parte IS
  '0 = lo marcado en la carga. >0 = una parte que se separó para una nota de crédito que acredita menos unidades.';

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
    -- Las unidades que acredita la nota: las del renglón, o su cantidad por
    -- el factor con que se cruzó ese producto.
    v_u := coalesce(nullif(v_r->>'unidades', '')::numeric,
                    nullif(v_r->>'cant', '')::numeric * coalesce((
                      SELECT nullif(c->>'factor', '')::numeric FROM jsonb_array_elements(coalesce(v_r->'candidatos', '[]'::jsonb)) c
                       WHERE (c->>'id')::bigint = p_erroneo LIMIT 1), 1));
    IF v_u IS NOT NULL AND v_u > 0 AND v_e.unidades > v_u THEN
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
      UPDATE public.compra_renglon_erroneo SET unidades = unidades - v_u, updated_at = now() WHERE id = p_erroneo;
      v_r := v_r || jsonb_build_object('como', 'manual', 'erroneo_id', v_id, 'partido_de', p_erroneo,
                                       'quedan', v_e.unidades - v_u, 'resuelto_por', v_actor, 'resuelto_at', now());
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
