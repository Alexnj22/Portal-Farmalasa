SET lock_timeout = '5s';

-- Nota de crédito automática (2026-12-10, pedido del usuario: «al reconocer la
-- nota él solo debe hacer el proceso, y notificar»).
--
-- Cuando entra una nota de crédito (tipo 05) de un proveedor, sus renglones se
-- cruzan contra lo que vino por error (`compra_renglon_erroneo`) del mismo
-- proveedor que está en vencidos o por mover. La NOTA se registra en el libro
-- una sola vez (el documento fiscal es uno); la SALIDA va por producto.
--
-- Cómo se decide cada renglón (`compra_nota_cruce`, decisiones del usuario):
--   auto       mismo código y lote, y la cantidad × la presentación con que se
--              cargó da las mismas unidades. Si hay varios con ese lote pero UNO
--              solo cuadra en cantidad, también (caso Lactulax de la 5058).
--   sugerido   mismo código y cantidad, otro lote (los Sterimar de la 5058,
--              con los lotes cruzados): lo confirma una persona.
--   revisar    varios que cuadran, o ninguno en cantidad.
--   vencidos   sin erróneo, pero está en vencidos de Bodega con ese lote (la
--              Dextrosa de la 5058 llegó a vencidos por otro camino): se
--              sugiere darle salida desde ahí, a confirmar.
--   en_bodega  sólo está como existencia buena: no se descarta solo. O el
--              proveedor se equivocó y hay que reclamar, o viene refacturado.
--   faltante_probable  no está en ningún lado.
-- Una persona resuelve lo pendiente con `compra_nota_resolver`: elige el
-- erróneo, confirma la salida desde vencidos, o marca «faltante, no hay nada
-- que sacar». El renglón cuenta como resuelto cuando su erróneo salió o es
-- faltante.
--
-- La salida usa el MISMO camino que «Dar salida» (darSalidaErroneo en
-- cargar-compra-erp, con su candado de estado y su comprobación). La fila de
-- `compra_nota_auto` se inserta antes de hacer nada: una nota no se procesa dos
-- veces.

CREATE TABLE IF NOT EXISTS public.compra_nota_auto (
  document_id   bigint PRIMARY KEY REFERENCES public.purchase_dte_documents(id),
  estado        text NOT NULL DEFAULT 'procesando'
                CHECK (estado IN ('procesando', 'saliendo', 'procesada', 'sin_verificar', 'fallida')),
  renglones     jsonb NOT NULL DEFAULT '[]'::jsonb,
  detalle       text,
  procesada_por uuid,          -- null = la corrida automática
  avisado_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.compra_nota_auto ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS compra_nota_auto_select ON public.compra_nota_auto;
CREATE POLICY compra_nota_auto_select ON public.compra_nota_auto FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('cargar_compra', 'can_view'))
      OR (SELECT public.auth_has_module_permission('compras', 'can_view')));
REVOKE ALL ON public.compra_nota_auto FROM anon;

-- ── El cruce: sólo lectura ─────────────────────────────────────────────────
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
             e.descripcion
        FROM public.compra_renglon_erroneo e
        LEFT JOIN public.compra_carga cc ON cc.id = e.compra_carga_id
       WHERE e.emisor_nit = p_nit AND v_cod <> '' AND e.codigo_proveedor = v_cod
         AND e.estado IN ('en_vencidos', 'por_mover') AND e.nota_credito_document_id IS NULL
         AND e.nota_papel_id IS NULL
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'estado', estado, 'unidades', unidades,
                     'lote', lote, 'factor', factor, 'descripcion', descripcion) ORDER BY id), '[]'::jsonb),
           array_agg(id ORDER BY id) FILTER (WHERE v_lote <> '' AND lote = v_lote AND unidades = v_cant * factor),
           array_agg(id ORDER BY id) FILTER (WHERE (v_lote = '' OR lote <> v_lote) AND unidades = v_cant * factor)
      INTO v_cands, v_exact, v_cruz
      FROM c;

    v_row := jsonb_build_object('item', l->'item', 'codigo', v_cod, 'lote', v_lote, 'cant', v_cant,
                                'descripcion', l->>'descripcion', 'candidatos', v_cands);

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
                 'carga_id', v_carga, 'renglon', v_ren, 'compra_document_id', v_doc);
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

-- ── Ligar lo exacto (lo llama la edge function, con la llave del servidor) ──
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
    v_out := v_out || jsonb_build_array(r);
  END LOOP;
  UPDATE public.compra_nota_auto SET renglones = v_out, updated_at = now() WHERE document_id = p_doc;
  RETURN v_out;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_auto_ligar(bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_auto_ligar(bigint, jsonb) TO service_role;

-- ── El estado vivo de una nota ─────────────────────────────────────────────
-- Resuelto = su erróneo ya salió, o se marcó faltante.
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
    'monto_total', d.monto_total, 'fecha_emision', d.fecha_emision,
    'estado', a.estado, 'detalle', a.detalle, 'created_at', a.created_at,
    'total', (SELECT count(*) FROM x),
    'resueltos', (SELECT count(*) FROM x WHERE x.resuelto),
    'renglones', (SELECT coalesce(jsonb_agg(x.r || jsonb_build_object('resuelto', x.resuelto,
                    'erroneo_estado', x.eestado, 'erroneo_nota', x.enota, 'erroneo_descripcion', x.edesc)
                    ORDER BY x.ord), '[]'::jsonb) FROM x))
    FROM a JOIN public.purchase_dte_documents d ON d.id = a.document_id;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_auto_estado(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_auto_estado(bigint) TO service_role;

-- La lista para la pantalla: las notas de los últimos 60 días, primero las que
-- tienen algo pendiente. Un único JSON (no hay techo de 1000).
CREATE OR REPLACE FUNCTION public.get_compra_notas_auto()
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
    SELECT coalesce(json_agg(e ORDER BY (e->>'resueltos')::int = (e->>'total')::int, e->>'created_at' DESC), '[]'::json)
      FROM (SELECT public.compra_nota_auto_estado(a.document_id) e
              FROM public.compra_nota_auto a
             WHERE a.created_at > now() - interval '60 days') s);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_compra_notas_auto() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_compra_notas_auto() TO authenticated, service_role;

-- ── Lo que resuelve una persona ────────────────────────────────────────────
-- p_accion: 'erroneo' (con p_erroneo), 'vencidos' (confirma la salida desde
-- vencidos: crea el erróneo de esa carga y lo liga) o 'faltante'.
-- Después, la salida es el «Dar salida» de siempre sobre ese erróneo.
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
                             'erroneo_id', p_erroneo, 'producto', v_r->>'descripcion'), 'portal');
  RETURN p_erroneo;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_resolver(bigint, integer, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compra_nota_resolver(bigint, integer, text, bigint) TO authenticated, service_role;

-- ── Cerrar la corrida y avisar ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.compra_nota_auto_cerrar(p_doc bigint, p_estado text, p_detalle text, p_quien uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_e jsonb;
  v_salieron integer; v_faltan integer;
  v_lista text; v_num text; v_titulo text; v_cuerpo text;
  v_gente uuid[];
BEGIN
  UPDATE public.compra_nota_auto
     SET estado = p_estado, detalle = p_detalle, procesada_por = p_quien, avisado_at = now(), updated_at = now()
   WHERE document_id = p_doc;
  v_e := public.compra_nota_auto_estado(p_doc);
  IF v_e IS NULL THEN RETURN NULL; END IF;
  v_salieron := (v_e->>'resueltos')::int;
  v_faltan := (v_e->>'total')::int - v_salieron;
  v_num := ltrim(right(coalesce(v_e->>'numero_control', ''), 15), '0');
  SELECT string_agg(split_part(r->>'descripcion', '\r', 1), ', ' ORDER BY (r->>'item')::int)
    INTO v_lista
    FROM jsonb_array_elements(v_e->'renglones') r WHERE NOT (r->>'resuelto')::boolean;

  v_titulo := 'Nota de crédito ' || v_num || ' de ' || coalesce(v_e->>'proveedor', 'proveedor');
  v_cuerpo := CASE WHEN v_salieron = 1 THEN 'Se dio salida a 1 producto.' ELSE 'Se dio salida a ' || v_salieron || ' productos.' END
           || CASE WHEN v_faltan = 0 THEN ' Está completa.'
                   ELSE ' ' || v_faltan || CASE WHEN v_faltan = 1 THEN ' queda' ELSE ' quedan' END || ' para revisar: ' || coalesce(v_lista, '') || '.' END
           || CASE WHEN p_estado <> 'procesada' THEN ' ' || coalesce(p_detalle, '') ELSE '' END;

  SELECT array_agg(DISTINCT e.id) INTO v_gente
    FROM public.employees e
    JOIN public.role_permissions rp ON rp.role_id = e.role_id
   WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
     AND rp.module_key IN ('compras', 'cargar_compra') AND rp.can_edit;
  IF v_gente IS NOT NULL THEN
    PERFORM public.notify_employees(v_gente, 'COMPRA_NOTA_CREDITO', v_titulo, v_cuerpo, '/cargar-compra?pestana=por-error',
      jsonb_build_object('document_id', p_doc, 'resueltos', v_salieron, 'faltan', v_faltan), true, NULL);
  END IF;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source)
  VALUES (p_quien, CASE WHEN p_quien IS NULL THEN 'Proceso automático' END, 'COMPRA_NOTA_AUTOMATICA', p_doc::text,
          jsonb_build_object('nota', v_e->>'numero_control', 'proveedor', v_e->>'proveedor', 'estado', p_estado,
                             'resueltos', v_salieron, 'faltan', v_faltan, 'detalle', p_detalle,
                             'renglones', v_e->'renglones'), 'sistema');
  RETURN v_e;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_auto_cerrar(bigint, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_auto_cerrar(bigint, text, text, uuid) TO service_role;

-- Las notas que la corrida automática toma: de hoy en adelante (la 5058 y las
-- anteriores se procesan a mano, cuando el usuario lo decida), sin anular, de
-- un proveedor que tiene algo por error pendiente, y no procesadas.
CREATE OR REPLACE FUNCTION public.compra_notas_por_procesar()
RETURNS SETOF bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
  SELECT d.id
    FROM public.purchase_dte_documents d
   WHERE d.tipo_dte = '05' AND NOT coalesce(d.invalidado, false)
     AND d.created_at >= '2026-12-10 23:00:00+00'
     AND d.created_at > now() - interval '15 days'
     AND NOT EXISTS (SELECT 1 FROM public.compra_nota_auto a WHERE a.document_id = d.id)
     AND EXISTS (SELECT 1 FROM public.compra_renglon_erroneo e
                  WHERE e.emisor_nit = d.emisor_nit AND e.estado IN ('en_vencidos', 'por_mover')
                    AND e.nota_credito_document_id IS NULL AND e.nota_papel_id IS NULL)
   ORDER BY d.created_at
   LIMIT 5;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_notas_por_procesar() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_notas_por_procesar() TO service_role;

-- ── El cron: cada 10 minutos en horario de Bodega (07:05–21:55 SV) ─────────
-- Sin notas nuevas, la corrida es una lectura de la base y ningún viaje al
-- sistema. En el entorno de pruebas no hay secreto: no se programa.
DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'sync_invoke_secret') THEN
    RAISE NOTICE 'Sin sync_invoke_secret: el cron de notas de crédito no se programa.';
    RETURN;
  END IF;
  PERFORM cron.unschedule('notas-credito-automaticas')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notas-credito-automaticas');
  PERFORM cron.schedule('notas-credito-automaticas', '5-59/10 13-23,0-3 * * *', $job$
    SELECT net.http_post(
      url := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/cargar-compra-erp',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sync_invoke_secret')),
      body := jsonb_build_object('accion', 'notas_auto'),
      timeout_milliseconds := 150000);
  $job$);
END $c$;
