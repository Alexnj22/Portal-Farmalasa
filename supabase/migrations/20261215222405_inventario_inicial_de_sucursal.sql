SET lock_timeout = '5s';

-- Inventario inicial de una sucursal nueva (2026-12-15). Cada escaneo guarda
-- una línea aunque el código no se reconozca (product_id null = por resolver):
-- quien cuenta no se detiene y otro la resuelve. No toca `inventory` ni los
-- conteos: al aprobar (migración aparte) se genera un conteo normal.

CREATE TABLE public.inventario_inicial (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre text NOT NULL CHECK (btrim(nombre) <> ''),
  branch_id bigint REFERENCES public.branches(id),
  estado text NOT NULL DEFAULT 'ABIERTO' CHECK (estado IN ('ABIERTO','CERRADO','APROBADO')),
  abierto_por uuid, cerrado_por uuid, cerrado_at timestamptz,
  aprobado_por uuid, aprobado_at timestamptz,
  conteo_id uuid REFERENCES public.conteos_inventario(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inventario_inicial_branch_idx ON public.inventario_inicial (branch_id);
CREATE INDEX inventario_inicial_conteo_idx ON public.inventario_inicial (conteo_id);

-- Quién cuenta: gente de varias sucursales, por eso no vale el alcance.
CREATE TABLE public.inventario_inicial_equipo (
  inventario_id bigint NOT NULL REFERENCES public.inventario_inicial(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (inventario_id, employee_id)
);
CREATE INDEX inventario_inicial_equipo_emp_idx ON public.inventario_inicial_equipo (employee_id);

CREATE TABLE public.inventario_inicial_lineas (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  inventario_id bigint NOT NULL REFERENCES public.inventario_inicial(id),
  clave uuid NOT NULL UNIQUE,              -- la pone el equipo: reintentar no duplica
  codigo text,
  product_id integer REFERENCES public.products(id),
  descripcion text,                         -- lo que dice la caja, si no se reconoció
  presentacion text,
  factor integer NOT NULL DEFAULT 1 CHECK (factor > 0),
  lote text, vence date,
  cantidad integer NOT NULL CHECK (cantidad > 0),
  contado_por uuid,
  resuelto_por uuid, resuelto_at timestamptz,
  anulada_por uuid, anulada_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (product_id IS NOT NULL OR coalesce(btrim(codigo), btrim(descripcion), '') <> '')
);
CREATE INDEX inventario_inicial_lineas_inv_idx ON public.inventario_inicial_lineas (inventario_id, id DESC);
CREATE INDEX inventario_inicial_lineas_prod_idx ON public.inventario_inicial_lineas (product_id);

-- El costo de ellos, SIEMPRE por unidad (así se compara con el nuestro).
CREATE TABLE public.inventario_inicial_costos (
  inventario_id bigint NOT NULL REFERENCES public.inventario_inicial(id) ON DELETE CASCADE,
  product_id integer NOT NULL REFERENCES public.products(id),
  costo_unidad numeric NOT NULL CHECK (costo_unidad > 0),
  origen text NOT NULL DEFAULT 'mano' CHECK (origen IN ('mano','listado')),
  puesto_por uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (inventario_id, product_id)
);
CREATE INDEX inventario_inicial_costos_prod_idx ON public.inventario_inicial_costos (product_id);

-- ── Quién ─────────────────────────────────────────────────────────────────
CREATE FUNCTION public.inventario_inicial_dirige() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT coalesce(public.auth_has_module_permission('productos_editar_datos', 'can_view'), false)
     AND coalesce(public.auth_no_bloqueado(), false);
$$;
CREATE FUNCTION public.inventario_inicial_mios() RETURNS SETOF bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT e.inventario_id FROM inventario_inicial_equipo e
  WHERE e.employee_id = public.auth_employee_id() AND public.auth_no_bloqueado();
$$;

ALTER TABLE public.inventario_inicial ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventario_inicial_equipo ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventario_inicial_lineas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventario_inicial_costos ENABLE ROW LEVEL SECURITY;
CREATE POLICY inventario_inicial_select ON public.inventario_inicial FOR SELECT TO authenticated
  USING ((SELECT inventario_inicial_dirige()) OR id IN (SELECT inventario_inicial_mios()));
CREATE POLICY inventario_inicial_equipo_select ON public.inventario_inicial_equipo FOR SELECT TO authenticated
  USING ((SELECT inventario_inicial_dirige()) OR inventario_id IN (SELECT inventario_inicial_mios()));
CREATE POLICY inventario_inicial_lineas_select ON public.inventario_inicial_lineas FOR SELECT TO authenticated
  USING ((SELECT inventario_inicial_dirige()) OR inventario_id IN (SELECT inventario_inicial_mios()));
-- Los costos, sólo quien dirige.
CREATE POLICY inventario_inicial_costos_select ON public.inventario_inicial_costos FOR SELECT TO authenticated
  USING ((SELECT inventario_inicial_dirige()));
REVOKE ALL ON public.inventario_inicial, public.inventario_inicial_equipo,
  public.inventario_inicial_lineas, public.inventario_inicial_costos FROM anon, authenticated;
GRANT SELECT ON public.inventario_inicial, public.inventario_inicial_equipo,
  public.inventario_inicial_lineas, public.inventario_inicial_costos TO authenticated;

-- ── Abrir y equipo ────────────────────────────────────────────────────────
CREATE FUNCTION public.inventario_inicial_abrir(p_nombre text, p_branch_id bigint DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_id bigint;
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  INSERT INTO inventario_inicial (nombre, branch_id, abierto_por)
  VALUES (btrim(p_nombre), p_branch_id, auth_employee_id()) RETURNING id INTO v_id;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_ABIERTO', v_id::text, jsonb_build_object('branch_id', p_branch_id), 'ADMIN_PANEL');
  RETURN v_id;
END $$;

CREATE FUNCTION public.inventario_inicial_poner_equipo(p_id bigint, p_empleados uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  PERFORM 1 FROM inventario_inicial WHERE id = p_id AND estado = 'ABIERTO' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVENTARIO_CERRADO'; END IF;
  DELETE FROM inventario_inicial_equipo WHERE inventario_id = p_id AND NOT employee_id = ANY (coalesce(p_empleados, '{}'));
  INSERT INTO inventario_inicial_equipo (inventario_id, employee_id)
  SELECT p_id, x FROM unnest(coalesce(p_empleados, '{}')) x WHERE x IS NOT NULL ON CONFLICT DO NOTHING;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_EQUIPO', p_id::text, jsonb_build_object('empleados', to_jsonb(p_empleados)), 'ADMIN_PANEL');
END $$;

-- ── Qué es este código: coincidencia EXACTA, nunca parecida ───────────────
CREATE FUNCTION public.inventario_inicial_codigo(p_codigo text) RETURNS json
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT coalesce(json_agg(json_build_object(
    'id', p.id, 'nombre', p.nombre, 'codigo_barras', p.codigo_barras,
    'regulado', coalesce(p.regulado, false), 'perecedero', coalesce(p.perecedero, false), 'activo', p.activo)), '[]'::json)
  FROM products p
  WHERE btrim(p_codigo) <> '' AND (
    p.id IN (SELECT q.id FROM products q WHERE ltrim(upper(btrim(q.codigo_barras)), '0') = ltrim(upper(btrim(p_codigo)), '0')
                                          AND btrim(q.codigo_barras) <> '')
    OR p.id IN (SELECT c.product_id FROM producto_codigos c WHERE ltrim(upper(c.codigo), '0') = ltrim(upper(btrim(p_codigo)), '0')));
$$;

-- ── Contar ────────────────────────────────────────────────────────────────
CREATE FUNCTION public.inventario_inicial_anotar(
  p_id bigint, p_clave uuid, p_codigo text, p_product_id integer, p_descripcion text,
  p_presentacion text, p_factor integer, p_lote text, p_vence date, p_cantidad integer) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_id bigint; v_estado text; v_reg boolean; v_per boolean; v_lote text := nullif(upper(btrim(p_lote)), '');
BEGIN
  IF NOT (inventario_inicial_dirige() OR p_id IN (SELECT inventario_inicial_mios())) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT id INTO v_id FROM inventario_inicial_lineas WHERE clave = p_clave AND inventario_id = p_id;
  IF FOUND THEN RETURN v_id; END IF;
  SELECT estado INTO v_estado FROM inventario_inicial WHERE id = p_id FOR KEY SHARE;
  IF v_estado IS DISTINCT FROM 'ABIERTO' THEN RAISE EXCEPTION 'INVENTARIO_CERRADO'; END IF;
  IF p_vence IS NOT NULL AND (p_vence < DATE '2015-01-01' OR p_vence > current_date + interval '15 years') THEN
    RAISE EXCEPTION 'VENCE_FUERA_DE_RANGO'; END IF;
  IF p_product_id IS NOT NULL THEN
    SELECT coalesce(regulado, false), coalesce(perecedero, false) INTO v_reg, v_per FROM products WHERE id = p_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
    IF nullif(btrim(p_presentacion), '') IS NULL THEN RAISE EXCEPTION 'PRESENTACION_REQUERIDA'; END IF;
    IF v_reg AND (v_lote IS NULL OR conteo_lote_es_generico(v_lote)) THEN RAISE EXCEPTION 'LOTE_REQUERIDO'; END IF;
    IF (v_reg OR v_per) AND p_vence IS NULL THEN RAISE EXCEPTION 'VENCE_REQUERIDO'; END IF;
  END IF;
  INSERT INTO inventario_inicial_lineas (inventario_id, clave, codigo, product_id, descripcion, presentacion, factor, lote, vence, cantidad, contado_por)
  VALUES (p_id, p_clave, nullif(btrim(p_codigo), ''), p_product_id, nullif(btrim(p_descripcion), ''),
          nullif(btrim(p_presentacion), ''), coalesce(p_factor, 1), v_lote, p_vence, p_cantidad, auth_employee_id())
  ON CONFLICT (clave) DO NOTHING RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Corregir es anular y volver a anotar: queda quién y cuándo.
CREATE FUNCTION public.inventario_inicial_anular(p_linea bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  UPDATE inventario_inicial_lineas l SET anulada_at = now(), anulada_por = auth_employee_id(), updated_at = now()
  FROM inventario_inicial i
  WHERE l.id = p_linea AND i.id = l.inventario_id AND i.estado = 'ABIERTO' AND l.anulada_at IS NULL
    AND (inventario_inicial_dirige() OR (l.contado_por = auth_employee_id() AND i.id IN (SELECT inventario_inicial_mios())));
  IF NOT FOUND THEN RAISE EXCEPTION 'LINEA_NO_SE_PUEDE_ANULAR'; END IF;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_LINEA_ANULADA', p_linea::text, '{}'::jsonb, 'ADMIN_PANEL');
END $$;

-- Resolver TODAS las líneas pendientes de un código de una vez.
CREATE FUNCTION public.inventario_inicial_resolver(p_id bigint, p_codigo text, p_linea bigint, p_product_id integer, p_presentacion text, p_factor integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE n int;
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = p_product_id) THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
  IF nullif(btrim(p_presentacion), '') IS NULL OR coalesce(p_factor, 0) < 1 THEN RAISE EXCEPTION 'PRESENTACION_REQUERIDA'; END IF;
  UPDATE inventario_inicial_lineas l
  SET product_id = p_product_id, presentacion = btrim(p_presentacion), factor = p_factor,
      resuelto_por = auth_employee_id(), resuelto_at = now(), updated_at = now()
  FROM inventario_inicial i
  WHERE i.id = p_id AND i.estado = 'ABIERTO' AND l.inventario_id = p_id AND l.product_id IS NULL AND l.anulada_at IS NULL
    AND (l.id = p_linea OR (nullif(btrim(p_codigo), '') IS NOT NULL AND l.codigo = btrim(p_codigo)));
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_RESUELTO', p_id::text,
          jsonb_build_object('codigo', p_codigo, 'linea', p_linea, 'product_id', p_product_id, 'factor', p_factor, 'lineas', n), 'ADMIN_PANEL');
  RETURN n;
END $$;

-- Costos: uno a mano o el listado entero. Lo escrito a mano no lo pisa el listado.
CREATE FUNCTION public.inventario_inicial_poner_costos(p_id bigint, p_filas jsonb, p_origen text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE n int;
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF p_origen NOT IN ('mano', 'listado') THEN RAISE EXCEPTION 'ORIGEN_NO_VALIDO'; END IF;
  INSERT INTO inventario_inicial_costos AS c (inventario_id, product_id, costo_unidad, origen, puesto_por)
  SELECT DISTINCT ON (r.product_id) p_id, r.product_id, r.costo_unidad, p_origen, auth_employee_id()
  FROM jsonb_to_recordset(p_filas) AS r(product_id integer, costo_unidad numeric)
  WHERE r.costo_unidad > 0 ORDER BY r.product_id, r.costo_unidad DESC
  ON CONFLICT (inventario_id, product_id) DO UPDATE
    SET costo_unidad = EXCLUDED.costo_unidad, origen = EXCLUDED.origen, puesto_por = EXCLUDED.puesto_por, updated_at = now()
    WHERE (EXCLUDED.origen = 'mano' OR c.origen = 'listado') AND c.costo_unidad IS DISTINCT FROM EXCLUDED.costo_unidad;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_COSTOS', p_id::text, jsonb_build_object('origen', p_origen, 'filas', n), 'ADMIN_PANEL');
  RETURN n;
END $$;

-- ── Cerrar: no se cierra con líneas a medias ─────────────────────────────
-- Frena: líneas sin producto, reguladas sin lote (o con lote genérico) y
-- reguladas o perecederas sin vencimiento (las resueltas después de anotar
-- no pasaron por la revisión de `anotar`). Devuelve qué falta; no lanza.
CREATE FUNCTION public.inventario_inicial_cerrar(p_id bigint) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_estado text; f json;
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT estado INTO v_estado FROM inventario_inicial WHERE id = p_id FOR UPDATE;
  IF v_estado IS DISTINCT FROM 'ABIERTO' THEN RAISE EXCEPTION 'INVENTARIO_CERRADO'; END IF;
  WITH x AS (
    SELECT l.id, CASE WHEN l.product_id IS NULL THEN 'sin_producto'
                      WHEN coalesce(p.regulado, false) AND (l.lote IS NULL OR conteo_lote_es_generico(l.lote)) THEN 'regulado_sin_lote'
                      WHEN (coalesce(p.regulado, false) OR coalesce(p.perecedero, false)) AND l.vence IS NULL THEN 'sin_vence' END falta
      FROM inventario_inicial_lineas l LEFT JOIN products p ON p.id = l.product_id
     WHERE l.inventario_id = p_id AND l.anulada_at IS NULL
  )
  SELECT json_build_object('sin_producto', count(*) FILTER (WHERE falta = 'sin_producto'),
                           'regulado_sin_lote', count(*) FILTER (WHERE falta = 'regulado_sin_lote'),
                           'sin_vence', count(*) FILTER (WHERE falta = 'sin_vence'),
                           'lineas', coalesce((array_agg(id ORDER BY id) FILTER (WHERE falta IS NOT NULL))[1:100], '{}'))
    INTO f FROM x;
  IF (f->>'sin_producto')::int + (f->>'regulado_sin_lote')::int + (f->>'sin_vence')::int > 0 THEN
    RETURN json_build_object('ok', false, 'falta', f);
  END IF;
  UPDATE inventario_inicial SET estado = 'CERRADO', cerrado_por = auth_employee_id(), cerrado_at = now() WHERE id = p_id;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_CERRADO', p_id::text, '{}'::jsonb, 'ADMIN_PANEL');
  RETURN json_build_object('ok', true);
END $$;

-- Volver a abrir lo cerrado (mientras no esté aprobado).
CREATE FUNCTION public.inventario_inicial_reabrir(p_id bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  UPDATE inventario_inicial SET estado = 'ABIERTO', cerrado_por = NULL, cerrado_at = NULL WHERE id = p_id AND estado = 'CERRADO';
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_SE_PUEDE_REABRIR'; END IF;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_REABIERTO', p_id::text, '{}'::jsonb, 'ADMIN_PANEL');
END $$;

-- ── La comparación: todo por unidad ───────────────────────────────────────
CREATE FUNCTION public.inventario_inicial_comparar(p_id bigint) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  RETURN (
    WITH l AS (
      SELECT product_id, sum(cantidad * factor) unidades FROM inventario_inicial_lineas
      WHERE inventario_id = p_id AND anulada_at IS NULL AND product_id IS NOT NULL GROUP BY 1
    ), n AS (
      SELECT DISTINCT ON (pp.product_id) pp.product_id, pp.costo / pp.factor costo, pp.vineta / pp.factor precio
      FROM product_precios pp JOIN l USING (product_id)
      WHERE pp.activo AND pp.factor > 0 ORDER BY pp.product_id, pp.factor, pp.id
    )
    SELECT coalesce(json_agg(json_build_object(
      'product_id', p.id, 'nombre', p.nombre, 'unidades', l.unidades,
      'costo_ellos', c.costo_unidad, 'costo_nuestro', n.costo, 'precio_nuestro', n.precio) ORDER BY p.nombre), '[]'::json)
    FROM l JOIN products p ON p.id = l.product_id
    LEFT JOIN n ON n.product_id = l.product_id
    LEFT JOIN inventario_inicial_costos c ON c.inventario_id = p_id AND c.product_id = l.product_id);
END $$;

DO $$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'inventario\_inicial\_%' LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
