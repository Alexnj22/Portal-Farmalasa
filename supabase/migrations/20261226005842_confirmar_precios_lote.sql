-- jsonb-agg: el de `precios_lote_devolver` son las sucursales de UN lote (un puñado), para la bitácora.
-- «Confirmar precios por lote»: la lista corta (usuario, 2026-12-22). Sólo los
-- lotes con existencia de productos que tienen dos precios Regular activos del
-- mismo tamaño y todavía no se sabe cuál trae impreso. Cada lote le toca a UNA
-- sucursal que lo tenga, repartidos parejo; lo que conteste vale para todas.
-- «Otro» lo resuelve quien aprueba conteos, que también puede devolver a la
-- sucursal un precio mal confirmado, con su motivo (2026-12-25). No cambia precios de venta ni
-- existencias, y no avisa a nadie. Necesita mig_precio_por_lote.sql.
SET lock_timeout = '5s';

CREATE TABLE public.lote_precio_tareas (
  lote_id      bigint PRIMARY KEY REFERENCES public.lotes(id) ON DELETE CASCADE,
  branch_id    bigint NOT NULL REFERENCES public.branches(id),
  estado       text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'EN_REVISION', 'CONFIRMADO')),
  tamano       integer NOT NULL CHECK (tamano > 0),
  precio       numeric(12,2) CHECK (precio > 0),
  nota         text,
  contestado_por uuid REFERENCES public.employees(id),
  contestado_at timestamptz,
  resuelto_por uuid REFERENCES public.employees(id),
  resuelto_at  timestamptz,
  devuelto_por uuid REFERENCES public.employees(id),
  devuelto_at  timestamptz,
  devuelto_motivo text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lote_precio_tareas_abiertas_idx ON public.lote_precio_tareas (branch_id, estado) WHERE estado <> 'CONFIRMADO';
CREATE INDEX lote_precio_tareas_sucursal_idx ON public.lote_precio_tareas (branch_id);
CREATE INDEX lote_precio_tareas_contesto_idx ON public.lote_precio_tareas (contestado_por);
CREATE INDEX lote_precio_tareas_resolvio_idx ON public.lote_precio_tareas (resuelto_por);
CREATE INDEX lote_precio_tareas_devolvio_idx ON public.lote_precio_tareas (devuelto_por);
ALTER TABLE public.lote_precio_tareas ENABLE ROW LEVEL SECURITY;
CREATE POLICY lote_precio_tareas_select ON public.lote_precio_tareas FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('conteo_inventario', 'can_view'))
         AND ((SELECT public.auth_module_scope('conteo_inventario')) = 'ALL' OR branch_id = (SELECT public.auth_employee_branch_id())));
CREATE POLICY bloqueo_global ON public.lote_precio_tareas AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado())) WITH CHECK ((SELECT public.auth_no_bloqueado()));
REVOKE ALL ON public.lote_precio_tareas FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.lote_precio_tareas FROM authenticated;
GRANT SELECT ON public.lote_precio_tareas TO authenticated;
GRANT ALL ON public.lote_precio_tareas TO service_role;

-- Los productos en duda: dos precios Regular distintos, activos, del mismo tamaño.
CREATE FUNCTION public.lote_precio_dudas() RETURNS TABLE (product_id integer, tamano integer, tipo text, precios numeric[])
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT DISTINCT ON (q.pid) q.pid, q.f, q.tipo, q.precios FROM (
    SELECT pp.product_id pid, pp.factor f, t.tipo, array_agg(DISTINCT round(pp.vineta, 2) ORDER BY round(pp.vineta, 2)) precios
      FROM product_precios pp JOIN presentaciones t ON t.id = pp.id_presentacion
     WHERE pp.activo AND pp.vineta > 0 AND pp.factor > 0 GROUP BY 1, 2, 3 HAVING count(DISTINCT round(pp.vineta, 2)) > 1) q
   ORDER BY q.pid, q.f DESC, q.tipo;
$$;

-- Pone la lista al día: quita lo que ya no hace falta y reparte lo nuevo.
CREATE FUNCTION public.lote_precio_repartir() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE r record; v_carga jsonb; v_b bigint; v_n int := 0;
BEGIN
  -- Otra persona la está poniendo al día ahora mismo.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('lote_precio_repartir', 0)) THEN RETURN 0; END IF;
  CREATE TEMP TABLE IF NOT EXISTS _lpt (lote_id bigint PRIMARY KEY, tamano int, salas bigint[]) ON COMMIT DROP;
  TRUNCATE _lpt;
  INSERT INTO _lpt
  SELECT l.id, d.tamano, array_agg(DISTINCT m.branch_id ORDER BY m.branch_id)
    FROM lote_precio_dudas() d JOIN lotes l ON l.product_id = d.product_id AND l.lote <> 'INICIAL' AND l.origen <> 'interno'
    JOIN lote_existencias e ON e.lote_id = l.id AND NOT e.vencidos AND e.existencia > 0
    JOIN erp_sucursal_map m ON m.erp_sucursal_id = e.erp_sucursal_id
   -- Uno devuelto se pregunta otra vez aunque una sucursal ya lo haya contado: a ésa no le toca.
   WHERE NOT EXISTS (SELECT 1 FROM lote_precios p WHERE p.lote_id = l.id AND NOT p.vencidos AND p.confirmado AND p.unidades > 0
                        AND (p.erp_sucursal_id = e.erp_sucursal_id
                             OR NOT EXISTS (SELECT 1 FROM lote_precio_tareas t WHERE t.lote_id = l.id AND t.devuelto_at IS NOT NULL)))
   GROUP BY 1, 2;

  -- Se vendió todo, el producto dejó de tener dos precios o el lote ya se confirmó por otro lado.
  DELETE FROM lote_precio_tareas t WHERE t.estado = 'PENDIENTE' AND NOT EXISTS (SELECT 1 FROM _lpt n WHERE n.lote_id = t.lote_id);

  SELECT coalesce(jsonb_object_agg(branch_id, n), '{}') INTO v_carga FROM (SELECT branch_id, count(*) n FROM lote_precio_tareas GROUP BY 1) q;
  -- Primero los que sólo tiene una sucursal; los demás, a la que menos lleva.
  -- Si la que lo tenía asignado ya no lo tiene, pasa a otra.
  FOR r IN SELECT n.* FROM _lpt n WHERE NOT EXISTS (SELECT 1 FROM lote_precio_tareas t WHERE t.lote_id = n.lote_id AND (t.estado <> 'PENDIENTE' OR t.branch_id = ANY (n.salas))) ORDER BY cardinality(n.salas), n.lote_id LOOP
    SELECT s INTO v_b FROM unnest(r.salas) s ORDER BY coalesce((v_carga->>s::text)::int, 0), s LIMIT 1;
    INSERT INTO lote_precio_tareas (lote_id, branch_id, tamano) VALUES (r.lote_id, v_b, r.tamano)
      ON CONFLICT (lote_id) DO UPDATE SET branch_id = EXCLUDED.branch_id, tamano = EXCLUDED.tamano, updated_at = now();
    v_carga := jsonb_set(v_carga, ARRAY[v_b::text], to_jsonb(coalesce((v_carga->>v_b::text)::int, 0) + 1));
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

-- El precio que se confirmó, en cada sucursal que tiene el lote. Donde ya se
-- contó o ya estaba confirmado no se toca: eso lo miró alguien ahí.
CREATE FUNCTION public.lote_precio_confirmar(p_lote_id bigint, p_precio numeric, p_tamano integer, p_por uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  PERFORM 1 FROM lote_precio_estado WHERE id FOR UPDATE;   -- una sola mano a la vez con el movimiento de inventario
  CREATE TEMP TABLE IF NOT EXISTS _lpd (suc smallint, ex numeric) ON COMMIT DROP;
  TRUNCATE _lpd;
  INSERT INTO _lpd SELECT e.erp_sucursal_id, e.existencia FROM lote_existencias e
   WHERE e.lote_id = p_lote_id AND NOT e.vencidos AND e.existencia > 0
     AND NOT EXISTS (SELECT 1 FROM lote_precio_conteos k WHERE k.lote_id = p_lote_id AND k.erp_sucursal_id = e.erp_sucursal_id AND NOT k.vencidos)
     AND NOT EXISTS (SELECT 1 FROM lote_precios p WHERE p.lote_id = p_lote_id AND p.erp_sucursal_id = e.erp_sucursal_id AND NOT p.vencidos AND p.confirmado AND p.unidades > 0);
  UPDATE lote_precios p SET unidades = 0, updated_at = now() FROM _lpd d
   WHERE p.lote_id = p_lote_id AND p.erp_sucursal_id = d.suc AND NOT p.vencidos AND p.unidades <> 0;
  INSERT INTO lote_precios (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades, unidades, confirmado, origen, por)
  SELECT p_lote_id, d.suc, false, p_precio, p_tamano, d.ex, true, 'lista', p_por FROM _lpd d
  ON CONFLICT (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades)
    DO UPDATE SET unidades = EXCLUDED.unidades, confirmado = true, origen = 'lista', por = EXCLUDED.por, at = now(), updated_at = now();
END $$;

-- Lo que le toca a la sucursal; a quien aprueba, también lo que espera revisión de todas y lo ya confirmado, por si hay que devolverlo.
CREATE FUNCTION public.precios_lote_lista(p_branch_id bigint) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_aprueba boolean := coalesce(auth_has_module_permission('conteo_inventario', 'can_approve'), false);
BEGIN
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_edit'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND p_branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  PERFORM lote_precio_repartir();
  RETURN (WITH d AS MATERIALIZED (SELECT * FROM lote_precio_dudas()),
    t AS (
      SELECT t.*, l.lote, l.vence, l.product_id, p.nombre producto, p.foto_url foto, p.codigo_barras codigo, b.name sucursal, e.id quien_id, e.nombre_corto quien, e.photo_url quien_foto, v.nombre_corto devolvio, v.photo_url devolvio_foto,
             coalesce((SELECT d.tipo FROM d WHERE d.product_id = l.product_id AND d.tamano = t.tamano),
                      (SELECT pr.tipo FROM product_precios pp JOIN presentaciones pr ON pr.id = pp.id_presentacion WHERE pp.product_id = l.product_id AND pp.factor = t.tamano ORDER BY pp.activo DESC, pp.id LIMIT 1)) presentacion,
             (SELECT coalesce(json_agg(q.v ORDER BY q.v), '[]'::json) FROM (
                SELECT unnest(d.precios) v FROM d WHERE d.product_id = l.product_id AND d.tamano = t.tamano
                UNION SELECT lp.vineta FROM lote_precios lp WHERE lp.lote_id = t.lote_id AND lp.vineta_unidades = t.tamano) q) precios
        FROM lote_precio_tareas t JOIN lotes l ON l.id = t.lote_id JOIN products p ON p.id = l.product_id JOIN branches b ON b.id = t.branch_id
        LEFT JOIN employees e ON e.id = coalesce(t.resuelto_por, t.contestado_por) LEFT JOIN employees v ON v.id = t.devuelto_por
       WHERE CASE WHEN t.estado = 'CONFIRMADO' THEN v_aprueba AND t.branch_id = p_branch_id AND EXISTS (SELECT 1 FROM lote_existencias x WHERE x.lote_id = t.lote_id AND x.existencia > 0)
                  ELSE t.branch_id = p_branch_id OR (v_aprueba AND t.estado = 'EN_REVISION') END
    ), j AS (
      SELECT t.estado, t.branch_id, json_build_object('lote_id', t.lote_id, 'lote', t.lote, 'vence', t.vence, 'producto_id', t.product_id, 'producto', t.producto, 'foto', t.foto,
               'codigo', nullif(btrim(t.codigo), ''), 'presentacion', t.presentacion, 'precios', t.precios, 'sucursal', t.sucursal, 'precio', t.precio, 'nota', t.nota,
               'contestado_at', t.contestado_at, 'contestado_por', CASE WHEN t.quien_id IS NOT NULL THEN json_build_object('id', t.quien_id, 'nombre', t.quien, 'photo_url', t.quien_foto) END,
               'devuelto_motivo', t.devuelto_motivo, 'devuelto_por', CASE WHEN t.devuelto_por IS NOT NULL THEN json_build_object('id', t.devuelto_por, 'nombre', t.devolvio, 'photo_url', t.devolvio_foto) END) f,
             t.producto, t.lote, t.contestado_at FROM t)
    SELECT json_build_object(
      'pendientes', (SELECT coalesce(json_agg(f ORDER BY producto, lote), '[]'::json) FROM j WHERE estado = 'PENDIENTE' AND branch_id = p_branch_id),
      'en_revision', (SELECT coalesce(json_agg(f ORDER BY contestado_at), '[]'::json) FROM j WHERE estado = 'EN_REVISION'),
      'confirmados', (SELECT coalesce(json_agg(f ORDER BY producto, lote), '[]'::json) FROM j WHERE estado = 'CONFIRMADO'),
      'puede_resolver', v_aprueba,
      'hechos', (SELECT count(*) FROM lote_precio_tareas x WHERE x.branch_id = p_branch_id AND x.estado <> 'PENDIENTE'),
      'total', (SELECT count(*) FROM lote_precio_tareas x WHERE x.branch_id = p_branch_id)));
END $$;

-- Un precio de los conocidos confirma el lote. Cualquier otra cosa va a revisión.
CREATE FUNCTION public.precios_lote_contestar(p_lote_id bigint, p_precio numeric DEFAULT NULL, p_nota text DEFAULT NULL) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE t lote_precio_tareas; v_yo uuid := auth_employee_id(); v_precio numeric(12,2) := round(p_precio, 2); v_conocido boolean; v_pid int;
BEGIN
  IF v_yo IS NULL OR NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_edit'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT * INTO t FROM lote_precio_tareas WHERE lote_id = p_lote_id FOR UPDATE;
  IF t.lote_id IS NULL THEN RAISE EXCEPTION 'YA_NO_HACE_FALTA'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND t.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  -- El reintento de lo mismo se contesta igual; otra respuesta, no la pisa.
  IF t.estado <> 'PENDIENTE' THEN
    IF t.contestado_por = v_yo AND t.precio IS NOT DISTINCT FROM v_precio THEN RETURN json_build_object('ok', true, 'estado', t.estado, 'repetida', true); END IF;
    RAISE EXCEPTION 'YA_SE_CONTESTO';
  END IF;
  IF v_precio IS NOT NULL AND (v_precio <= 0 OR v_precio > 9999) THEN RAISE EXCEPTION 'PRECIO_INVALIDO'; END IF;
  IF v_precio IS NULL AND length(btrim(coalesce(p_nota, ''))) < 3 THEN RAISE EXCEPTION 'FALTA_PRECIO_O_NOTA'; END IF;
  SELECT product_id INTO v_pid FROM lotes WHERE id = p_lote_id;
  v_conocido := v_precio IS NOT NULL AND nullif(btrim(p_nota), '') IS NULL AND (
    EXISTS (SELECT 1 FROM lote_precio_dudas() d WHERE d.product_id = v_pid AND d.tamano = t.tamano AND v_precio = ANY (d.precios))
    OR EXISTS (SELECT 1 FROM lote_precios p WHERE p.lote_id = p_lote_id AND p.vineta_unidades = t.tamano AND p.vineta = v_precio));
  IF v_conocido THEN PERFORM lote_precio_confirmar(p_lote_id, v_precio, t.tamano, v_yo); END IF;
  UPDATE lote_precio_tareas SET estado = CASE WHEN v_conocido THEN 'CONFIRMADO' ELSE 'EN_REVISION' END, precio = v_precio, nota = left(nullif(btrim(p_nota), ''), 200),
         contestado_por = v_yo, contestado_at = now(), updated_at = now() WHERE lote_id = p_lote_id;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (v_yo, 'PRECIO_DE_LOTE_CONTESTADO', p_lote_id::text, jsonb_build_object('precio', v_precio, 'nota', nullif(btrim(p_nota), ''), 'confirmado', v_conocido), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'estado', CASE WHEN v_conocido THEN 'CONFIRMADO' ELSE 'EN_REVISION' END);
END $$;

-- Quien aprueba conteos devuelve a la sucursal un precio ya confirmado. Quita en
-- todas lo que salió de esta lista, también lo que viajó en un traslado; lo que
-- alguien contó con la caja en la mano se queda. `p_precio`, el que se está
-- viendo: si otra persona ya lo cambió, no se toca.
CREATE FUNCTION public.precios_lote_devolver(p_lote_id bigint, p_precio numeric, p_motivo text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE t lote_precio_tareas; v_yo uuid := auth_employee_id(); v_motivo text := left(nullif(btrim(p_motivo), ''), 200); v_quien uuid; v_desde timestamptz;
        v_ids bigint[]; v_antes jsonb; v_compra boolean;
BEGIN
  IF v_yo IS NULL OR NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_approve'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT * INTO t FROM lote_precio_tareas WHERE lote_id = p_lote_id FOR UPDATE;
  IF t.lote_id IS NULL THEN RAISE EXCEPTION 'YA_NO_HACE_FALTA'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND t.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  IF length(coalesce(v_motivo, '')) < 3 THEN RAISE EXCEPTION 'FALTA_MOTIVO'; END IF;
  IF t.estado = 'PENDIENTE' AND t.devuelto_por = v_yo AND t.devuelto_motivo = v_motivo THEN RETURN json_build_object('ok', true, 'estado', t.estado, 'repetida', true); END IF;
  IF t.estado <> 'CONFIRMADO' OR t.precio IS DISTINCT FROM round(p_precio, 2) THEN RAISE EXCEPTION 'YA_SE_CONTESTO'; END IF;

  v_quien := coalesce(t.resuelto_por, t.contestado_por); v_desde := coalesce(t.resuelto_at, t.contestado_at);
  PERFORM 1 FROM lote_precio_estado WHERE id FOR UPDATE;   -- una sola mano a la vez con el movimiento de inventario
  SELECT array_agg(p.id), jsonb_agg(jsonb_build_object('sucursal', p.erp_sucursal_id, 'vencidos', p.vencidos, 'unidades', p.unidades, 'origen', p.origen) ORDER BY p.erp_sucursal_id, p.vencidos)
    INTO v_ids, v_antes FROM lote_precios p
   WHERE p.lote_id = p_lote_id AND p.vineta = t.precio AND p.vineta_unidades = t.tamano
     AND (p.origen = 'lista' OR (p.origen = 'traslado' AND p.por IS NOT DISTINCT FROM v_quien AND p.at >= v_desde));
  -- Si una compra trajo ese precio, se sigue ofreciendo, sin confirmar; si no, deja de existir.
  SELECT EXISTS (SELECT 1 FROM lotes l JOIN compra_registro c ON c.erp_product_id = l.product_id LEFT JOIN LATERAL jsonb_array_elements(coalesce(c.lotes, '[]')) x(v) ON true
                  WHERE l.id = p_lote_id AND lote_normal(coalesce(x.v->>'lote', c.lote)) = l.lote
                    AND round(coalesce(nullif(x.v->>'vineta', '')::numeric, c.vineta), 2) = t.precio AND coalesce(c.unidades_por_presentacion, 1) = t.tamano) INTO v_compra;
  IF v_compra THEN
    DELETE FROM lote_precio_movimientos WHERE lote_precio_id = ANY (v_ids);
    UPDATE lote_precios SET unidades = 0, confirmado = false, origen = 'compra', updated_at = now() WHERE id = ANY (v_ids);
  ELSE
    DELETE FROM lote_precios WHERE id = ANY (v_ids);
  END IF;
  UPDATE lote_precio_tareas SET estado = 'PENDIENTE', precio = NULL, nota = NULL, contestado_por = NULL, contestado_at = NULL, resuelto_por = NULL, resuelto_at = NULL,
         devuelto_por = v_yo, devuelto_at = now(), devuelto_motivo = v_motivo, updated_at = now() WHERE lote_id = p_lote_id;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (v_yo, 'PRECIO_DE_LOTE_DEVUELTO', p_lote_id::text, jsonb_build_object('motivo', v_motivo, 'precio', t.precio, 'confirmado_por', v_quien, 'confirmado_at', v_desde, 'quitado', coalesce(v_antes, '[]')), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'estado', 'PENDIENTE');
END $$;

-- Quien aprueba conteos decide lo que quedó en revisión: con precio lo confirma; sin precio vuelve a la sucursal.
CREATE FUNCTION public.precios_lote_resolver(p_lote_id bigint, p_precio numeric DEFAULT NULL) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE t lote_precio_tareas; v_yo uuid := auth_employee_id(); v_precio numeric(12,2) := round(p_precio, 2);
BEGIN
  IF v_yo IS NULL OR NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_approve'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT * INTO t FROM lote_precio_tareas WHERE lote_id = p_lote_id FOR UPDATE;
  IF t.lote_id IS NULL OR t.estado <> 'EN_REVISION' THEN RAISE EXCEPTION 'YA_SE_CONTESTO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND t.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  IF v_precio IS NOT NULL AND (v_precio <= 0 OR v_precio > 9999) THEN RAISE EXCEPTION 'PRECIO_INVALIDO'; END IF;
  IF v_precio IS NOT NULL THEN
    PERFORM lote_precio_confirmar(p_lote_id, v_precio, t.tamano, v_yo);
    UPDATE lote_precio_tareas SET estado = 'CONFIRMADO', precio = v_precio, resuelto_por = v_yo, resuelto_at = now(), updated_at = now() WHERE lote_id = p_lote_id;
  ELSE
    UPDATE lote_precio_tareas SET estado = 'PENDIENTE', precio = NULL, nota = NULL, contestado_por = NULL, contestado_at = NULL, updated_at = now() WHERE lote_id = p_lote_id;
  END IF;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (v_yo, 'PRECIO_DE_LOTE_RESUELTO', p_lote_id::text, jsonb_build_object('precio', v_precio, 'antes', t.precio, 'nota', t.nota), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'estado', CASE WHEN v_precio IS NOT NULL THEN 'CONFIRMADO' ELSE 'PENDIENTE' END);
END $$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['lote_precio_dudas()', 'lote_precio_repartir()', 'lote_precio_confirmar(bigint,numeric,integer,uuid)',
                           'precios_lote_lista(bigint)', 'precios_lote_contestar(bigint,numeric,text)', 'precios_lote_resolver(bigint,numeric)', 'precios_lote_devolver(bigint,numeric,text)'] LOOP
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.' || f || ' FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO service_role';
    IF f LIKE 'precios_lote_%' THEN EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO authenticated'; END IF;
  END LOOP;
END $g$;
NOTIFY pgrst, 'reload schema';
