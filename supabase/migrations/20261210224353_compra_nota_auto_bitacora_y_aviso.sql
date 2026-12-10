SET lock_timeout = '5s';

-- audit_logs.source sólo acepta ADMIN_PANEL, KIOSK o SYSTEM: la resolución de
-- una persona va como ADMIN_PANEL y la corrida automática como SYSTEM. Y el
-- aviso cuenta como «salida» sólo lo que salió: un faltante va aparte.
CREATE OR REPLACE FUNCTION public.compra_nota_resolver(p_doc bigint, p_item integer, p_accion text, p_erroneo bigint DEFAULT NULL)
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
  v_actor uuid := public.auth_employee_id();
BEGIN
  IF NOT public.auth_can_edit_any(ARRAY['compras', 'cargar_compra']) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT * INTO v_a FROM public.compra_nota_auto WHERE document_id = p_doc FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa nota no está en la lista.'; END IF;
  IF v_a.estado = 'procesando' THEN RAISE EXCEPTION 'La nota se está procesando: espera un momento.'; END IF;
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

REVOKE EXECUTE ON FUNCTION public.compra_nota_resolver(bigint, integer, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compra_nota_resolver(bigint, integer, text, bigint) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.compra_nota_auto_cerrar(p_doc bigint, p_estado text, p_detalle text, p_quien uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_e jsonb;
  v_salieron integer; v_faltan integer; v_nada integer;
  v_lista text; v_num text; v_titulo text; v_cuerpo text;
  v_gente uuid[];
BEGIN
  UPDATE public.compra_nota_auto
     SET estado = p_estado, detalle = p_detalle, procesada_por = p_quien, avisado_at = now(), updated_at = now()
   WHERE document_id = p_doc;
  v_e := public.compra_nota_auto_estado(p_doc);
  IF v_e IS NULL THEN RETURN NULL; END IF;
  -- Salida = su erróneo ya salió; un faltante está resuelto pero no salió nada.
  SELECT count(*) FILTER (WHERE r->>'erroneo_estado' = 'salio'), count(*) FILTER (WHERE r->>'como' = 'faltante')
    INTO v_salieron, v_nada FROM jsonb_array_elements(v_e->'renglones') r;
  v_faltan := (v_e->>'total')::int - (v_e->>'resueltos')::int;
  v_num := ltrim(right(coalesce(v_e->>'numero_control', ''), 15), '0');
  SELECT string_agg(split_part(r->>'descripcion', '\r', 1), ', ' ORDER BY (r->>'item')::int)
    INTO v_lista
    FROM jsonb_array_elements(v_e->'renglones') r WHERE NOT (r->>'resuelto')::boolean;

  v_titulo := 'Nota de crédito ' || v_num || ' de ' || coalesce(v_e->>'proveedor', 'proveedor');
  v_cuerpo := CASE WHEN v_salieron = 1 THEN 'Se dio salida a 1 producto.' ELSE 'Se dio salida a ' || v_salieron || ' productos.' END
           || CASE WHEN v_nada = 1 THEN ' 1 sin nada que sacar.' WHEN v_nada > 1 THEN ' ' || v_nada || ' sin nada que sacar.' ELSE '' END
           || CASE WHEN v_faltan = 0 THEN ' Está completa.'
                   ELSE ' ' || v_faltan || CASE WHEN v_faltan = 1 THEN ' queda' ELSE ' quedan' END || ' para revisar: ' || coalesce(v_lista, '') || '.' END
           || CASE WHEN p_estado <> 'procesada' THEN ' ' || coalesce(p_detalle, '') ELSE '' END;

  SELECT array_agg(DISTINCT e.id) INTO v_gente
    FROM public.employees e
    JOIN public.role_permissions rp ON rp.role_id = e.role_id
   WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
     AND rp.module_key IN ('compras', 'cargar_compra') AND rp.can_edit;
  IF v_gente IS NOT NULL THEN
    PERFORM public.notify_employees(v_gente, 'COMPRA_NOTA_CREDITO', v_titulo, v_cuerpo, '/cargar-compra?tab=erroneos',
      jsonb_build_object('document_id', p_doc, 'resueltos', v_salieron, 'faltan', v_faltan), true, NULL);
  END IF;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source)
  VALUES (p_quien, CASE WHEN p_quien IS NULL THEN 'Proceso automático' END, 'COMPRA_NOTA_AUTOMATICA', p_doc::text,
          jsonb_build_object('nota', v_e->>'numero_control', 'proveedor', v_e->>'proveedor', 'estado', p_estado,
                             'resueltos', v_salieron, 'faltan', v_faltan, 'detalle', p_detalle,
                             'renglones', v_e->'renglones'), 'SYSTEM');
  RETURN v_e;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_auto_cerrar(bigint, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_auto_cerrar(bigint, text, text, uuid) TO service_role;
