-- Histórico de ventas y compras, sólo de consulta. Vive en tablas propias: no
-- entra a ventas, inventario, libros ni al Mín/Máx que se usa.
SET lock_timeout = '5s';

CREATE TABLE public.historico_sucursal (
  branch_id bigint PRIMARY KEY REFERENCES public.branches(id),
  nombre text NOT NULL,
  referencias integer[] NOT NULL DEFAULT '{}',
  ultima_venta date,
  cargado_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN public.historico_sucursal.referencias IS 'Sucursales con las que se compara el Mín/Máx, en orden. De la segunda en adelante, sólo lo que se vende bien en cuatro o más.';

CREATE TABLE public.historico_productos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id bigint NOT NULL REFERENCES public.historico_sucursal(branch_id),
  clave text NOT NULL,
  codigo text,
  codigo_norm text,
  nombre text NOT NULL,
  costo numeric,
  precio numeric,
  vigente boolean NOT NULL DEFAULT true,
  agotado boolean NOT NULL DEFAULT false,
  product_id integer REFERENCES public.products(id) ON DELETE SET NULL,
  factor double precision CHECK (factor > 0),
  estado text NOT NULL DEFAULT 'sin_producto' CHECK (estado IN ('segura', 'probable', 'equivalente', 'por_confirmar', 'sin_producto')),
  parecido numeric,
  mismo_codigo boolean NOT NULL DEFAULT false,
  liga_origen text NOT NULL DEFAULT 'carga' CHECK (liga_origen IN ('carga', 'conteo', 'persona')),
  corregido_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  corregido_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, clave),
  CHECK (estado NOT IN ('segura', 'probable', 'equivalente') OR factor IS NOT NULL)
);
COMMENT ON COLUMN public.historico_productos.factor IS 'Cuántas unidades del producto del catálogo hay en una de éste.';
COMMENT ON COLUMN public.historico_productos.mismo_codigo IS 'Su código de barras es el mismo del producto ligado.';
COMMENT ON COLUMN public.historico_productos.product_id IS 'En por_confirmar es sólo una sugerencia. En equivalente no es el mismo producto: sólo suma a su Mín/Máx.';
CREATE INDEX historico_productos_product_idx ON public.historico_productos (product_id);
CREATE INDEX historico_productos_codigo_idx ON public.historico_productos (branch_id, codigo_norm);

CREATE TABLE public.historico_vendedores (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id bigint NOT NULL REFERENCES public.historico_sucursal(branch_id),
  nombre text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, nombre)
);

CREATE TABLE public.historico_ventas (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id bigint NOT NULL REFERENCES public.historico_sucursal(branch_id),
  numero bigint NOT NULL,
  fecha date NOT NULL,
  hora time,
  vendedor_id bigint REFERENCES public.historico_vendedores(id),
  total numeric NOT NULL,
  estado text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, numero)
);
CREATE INDEX historico_ventas_fecha_idx ON public.historico_ventas (branch_id, fecha);
CREATE INDEX historico_ventas_vendedor_idx ON public.historico_ventas (vendedor_id);

CREATE TABLE public.historico_venta_lineas (
  venta_id bigint NOT NULL REFERENCES public.historico_ventas(id) ON DELETE CASCADE,
  orden integer NOT NULL,
  producto_id bigint REFERENCES public.historico_productos(id),
  servicio text,
  cantidad double precision NOT NULL,
  multiplicador double precision NOT NULL DEFAULT 1 CHECK (multiplicador > 0),
  monto double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venta_id, orden),
  CHECK ((producto_id IS NULL) <> (servicio IS NULL))
);
COMMENT ON COLUMN public.historico_venta_lineas.multiplicador IS 'Cuántas unidades del producto actual hay en una de la línea, si se vendió con un nombre anterior.';
COMMENT ON COLUMN public.historico_venta_lineas.servicio IS 'Lo cobrado que no es un producto. No cuenta para el Mín/Máx.';
CREATE INDEX historico_venta_lineas_producto_idx ON public.historico_venta_lineas (producto_id);

CREATE TABLE public.historico_compras (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id bigint NOT NULL REFERENCES public.historico_sucursal(branch_id),
  numero bigint NOT NULL,
  compra bigint,
  fecha date NOT NULL,
  proveedor text,
  producto_id bigint NOT NULL REFERENCES public.historico_productos(id),
  cantidad numeric NOT NULL,
  costo numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, numero)
);
CREATE INDEX historico_compras_producto_idx ON public.historico_compras (producto_id, fecha DESC);

CREATE TABLE public.historico_minmax (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id bigint NOT NULL REFERENCES public.historico_sucursal(branch_id),
  product_id integer REFERENCES public.products(id) ON DELETE CASCADE,
  producto_id bigint REFERENCES public.historico_productos(id) ON DELETE CASCADE,
  origen text NOT NULL CHECK (origen IN ('ventas', 'referencia', 'persona')),
  referencia_erp_id integer,
  sucursales integer,
  dias integer,
  velocidad double precision,
  unidades double precision,
  venta numeric,
  agotado boolean NOT NULL DEFAULT false,
  min_calc integer,
  max_calc integer,
  min_corregido integer CHECK (min_corregido >= 0),
  max_corregido integer,
  corregido_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  corregido_at timestamptz,
  revisar boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, product_id),
  UNIQUE (branch_id, producto_id),
  CHECK ((product_id IS NULL) <> (producto_id IS NULL)),
  CHECK ((min_corregido IS NULL) = (max_corregido IS NULL)),
  CHECK (max_corregido >= min_corregido)
);
COMMENT ON COLUMN public.historico_minmax.revisar IS 'Cambió porque un equivalente pasó a ser producto propio. Falta que administración lo confirme.';
COMMENT ON COLUMN public.historico_minmax.referencia_erp_id IS 'De qué sucursal sale el Mín/Máx cuando el origen es referencia.';
COMMENT ON COLUMN public.historico_minmax.sucursales IS 'En cuántas sucursales se vende bien, cuando el origen es referencia.';
COMMENT ON TABLE public.historico_minmax IS 'Mín/Máx propuesto. No es el que usa ninguna sucursal.';
CREATE INDEX historico_minmax_product_idx ON public.historico_minmax (product_id);
CREATE INDEX historico_minmax_producto_idx ON public.historico_minmax (producto_id);

DO $m$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['historico_sucursal','historico_productos','historico_vendedores','historico_ventas','historico_venta_lineas','historico_compras','historico_minmax'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('CREATE POLICY bloqueo_global ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()))', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT public.puede_ver_reportes_privados()))', t || '_select', t);
  END LOOP;
END $m$;

-- El código sin ceros a la izquierda; con menos de 8 cifras no identifica nada.
CREATE FUNCTION public.historico_codigo(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, extensions AS $$
  SELECT CASE WHEN length(c) >= 8 THEN c END FROM (SELECT ltrim(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '0') c) x;
$$;

-- Mín/Máx propuesto con la misma cuenta de las sucursales: 180 días, 15 y 25
-- días de venta, sin las ventas fuera de lo común. Sin listas, recalcula todo.
CREATE FUNCTION public.historico_recalcular(p_branch bigint, p_productos integer[] DEFAULT NULL, p_historicos bigint[] DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp AS $f$
DECLARE v_hoy date; v_desde date; v_referencias int[]; v_todo boolean := p_productos IS NULL AND p_historicos IS NULL; n int;
BEGIN
  SELECT ultima_venta, ultima_venta - 180, referencias INTO v_hoy, v_desde, v_referencias
    FROM historico_sucursal WHERE branch_id = p_branch FOR UPDATE;
  IF v_hoy IS NULL THEN RETURN 0; END IF;

  CREATE TEMP TABLE IF NOT EXISTS _historico_calc (
    product_id int, producto_id bigint, origen text, dias int, velocidad double precision, unidades double precision,
    venta numeric, agotado boolean, mn int, mx int, referencia int, sucursales int) ON COMMIT DROP;
  DELETE FROM pg_temp._historico_calc;

  INSERT INTO pg_temp._historico_calc
  WITH pp AS (
    SELECT p.id, p.agotado,
           CASE WHEN p.estado IN ('segura', 'probable', 'equivalente') THEN p.product_id END AS producto,
           CASE WHEN p.estado IN ('segura', 'probable', 'equivalente') AND p.product_id IS NOT NULL THEN p.factor ELSE 1 END AS k
      FROM historico_productos p
     WHERE p.branch_id = p_branch
  ), g AS (
    -- Se agrupa por el producto del catálogo; sin él, por el del histórico en negativo.
    SELECT id, k, agotado, coalesce(producto, -id) AS gk
      FROM pp WHERE v_todo OR producto = ANY (p_productos) OR (producto IS NULL AND id = ANY (p_historicos))
  ), l AS (
    SELECT g.gk, g.id, g.agotado, v.fecha, x.cantidad * x.multiplicador * g.k AS q, x.monto,
           v.fecha > v_desde AND x.cantidad > 0 AS cuenta
      FROM g JOIN historico_venta_lineas x ON x.producto_id = g.id JOIN historico_ventas v ON v.id = x.venta_id
  ), con_venta AS (
    SELECT id FROM l WHERE cuenta GROUP BY id
  ), grupo AS (
    SELECT gk, min(fecha) AS primera, max(fecha) AS ultima, bool_and(agotado) AS agotado,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY q) FILTER (WHERE cuenta) AS md,
           sum(monto) FILTER (WHERE cuenta) AS venta
      FROM l WHERE id IN (SELECT id FROM con_venta) GROUP BY 1
  ), dia AS (
    SELECT l.gk, l.fecha, sum(l.q) AS q
      FROM l JOIN grupo g USING (gk)
     WHERE l.cuenta AND l.q < greatest(g.md * 15, g.md + 1)
     GROUP BY 1, 2
  ), tope AS (
    SELECT gk, percentile_cont(0.92) WITHIN GROUP (ORDER BY q) AS cap FROM dia GROUP BY 1
  ), suma AS (
    SELECT gk, count(*)::int AS dias, sum(d.q) AS u, sum(least(d.q, t.cap)) AS w
      FROM dia d JOIN tope t USING (gk)
     GROUP BY 1
  ), ritmo AS (
    SELECT gk, g.venta, s.dias, s.u, s.w, g.agotado AND v_hoy - g.ultima > 7 AS ago, v_hoy - g.ultima AS sin,
           least(180, greatest(30, v_hoy - greatest(least(g.primera, v_hoy), v_desde) + 1)) AS periodo
      FROM grupo g JOIN suma s USING (gk)
  ), vel AS (
    SELECT *, CASE WHEN ago THEN least(1.5 * (w / periodo), w / greatest(30, periodo - sin)) ELSE w / periodo END AS v FROM ritmo
  ), mn AS (
    SELECT *, CASE WHEN dias >= 3 THEN greatest(floor(v * 15), CASE WHEN ceil(v * 25) > 1 THEN 1 ELSE 0 END)::int END AS m FROM vel
  )
  SELECT CASE WHEN gk > 0 THEN gk END, CASE WHEN gk < 0 THEN -gk END, 'ventas', dias, v, u, round(venta::numeric, 2), ago, m,
         CASE WHEN m IS NOT NULL THEN greatest(ceil(v * 25)::int, m + 1, 1) END
    FROM mn;

  -- Lo que sólo tienen las sucursales de referencia. Gana la primera de la lista.
  INSERT INTO pg_temp._historico_calc (product_id, origen, velocidad, unidades, venta, agotado, mn, mx, referencia, sucursales)
  SELECT DISTINCT ON (s.erp_product_id)
         s.erp_product_id, 'referencia', s.daily_velocity, s.units_sold_6m, s.revenue_6m, false, s.min_units, s.max_units, s.erp_sucursal_id, k.n
    FROM product_stock_params s JOIN products p ON p.id = s.erp_product_id
    JOIN (SELECT erp_product_id, count(*)::int AS n FROM product_stock_params WHERE abc_class IN ('A', 'B') GROUP BY 1) k ON k.erp_product_id = s.erp_product_id
   WHERE s.erp_sucursal_id = ANY (v_referencias) AND (s.erp_sucursal_id = v_referencias[1] OR k.n >= 4) AND s.abc_class IN ('A', 'B') AND s.max_units > 0 AND NOT coalesce(s.is_hidden, false)
     AND p.activo AND NOT coalesce(p.oculto_en_ventas, false)
     AND (v_todo OR s.erp_product_id = ANY (p_productos))
     AND NOT EXISTS (SELECT 1 FROM pg_temp._historico_calc c WHERE c.product_id = s.erp_product_id)
     AND NOT EXISTS (SELECT 1 FROM historico_productos q WHERE q.branch_id = p_branch AND q.product_id = s.erp_product_id
                       AND (q.estado IN ('segura', 'probable', 'equivalente') OR q.parecido >= 0.6))
   ORDER BY s.erp_product_id, array_position(v_referencias, s.erp_sucursal_id);

  -- Lo que alguien ya corrigió se queda, aunque la propuesta desaparezca.
  DELETE FROM historico_minmax m
   WHERE m.branch_id = p_branch AND m.max_corregido IS NULL
     AND (v_todo OR m.product_id = ANY (p_productos) OR m.producto_id = ANY (p_historicos))
     AND NOT EXISTS (SELECT 1 FROM pg_temp._historico_calc c WHERE coalesce(c.product_id, -c.producto_id) = coalesce(m.product_id, -m.producto_id));
  UPDATE historico_minmax m
     SET origen = 'persona', referencia_erp_id = NULL, sucursales = NULL, dias = NULL, velocidad = NULL, unidades = NULL, venta = NULL, agotado = false, min_calc = NULL, max_calc = NULL, updated_at = now()
   WHERE m.branch_id = p_branch AND m.max_corregido IS NOT NULL AND m.origen <> 'persona'
     AND (v_todo OR m.product_id = ANY (p_productos) OR m.producto_id = ANY (p_historicos))
     AND NOT EXISTS (SELECT 1 FROM pg_temp._historico_calc c WHERE coalesce(c.product_id, -c.producto_id) = coalesce(m.product_id, -m.producto_id));

  UPDATE historico_minmax m
     SET origen = c.origen, dias = c.dias, velocidad = c.velocidad, unidades = c.unidades, venta = c.venta,
         agotado = c.agotado, min_calc = c.mn, max_calc = c.mx, referencia_erp_id = c.referencia, sucursales = c.sucursales, updated_at = now()
    FROM pg_temp._historico_calc c
   WHERE m.branch_id = p_branch AND coalesce(m.product_id, -m.producto_id) = coalesce(c.product_id, -c.producto_id)
     AND (m.origen, m.dias, m.velocidad, m.unidades, m.venta, m.agotado, m.min_calc, m.max_calc, m.referencia_erp_id, m.sucursales)
         IS DISTINCT FROM (c.origen, c.dias, c.velocidad, c.unidades, c.venta, c.agotado, c.mn, c.mx, c.referencia, c.sucursales);
  INSERT INTO historico_minmax (branch_id, product_id, producto_id, origen, dias, velocidad, unidades, venta, agotado, min_calc, max_calc, referencia_erp_id, sucursales)
  SELECT p_branch, c.product_id, c.producto_id, c.origen, c.dias, c.velocidad, c.unidades, c.venta, c.agotado, c.mn, c.mx, c.referencia, c.sucursales
    FROM pg_temp._historico_calc c
   WHERE NOT EXISTS (SELECT 1 FROM historico_minmax m WHERE m.branch_id = p_branch AND coalesce(m.product_id, -m.producto_id) = coalesce(c.product_id, -c.producto_id));
  SELECT count(*) INTO n FROM pg_temp._historico_calc;
  RETURN n;
END $f$;

-- Cambia la liga de un producto. Es el único camino. No recalcula: quien la llama
-- junta lo que cambió y recalcula una sola vez.
CREATE FUNCTION public.historico_poner_liga(p_id bigint, p_product_id integer, p_factor double precision, p_estado text, p_origen text, p_quien uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v historico_productos; m historico_minmax;
BEGIN
  SELECT * INTO v FROM historico_productos WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
  UPDATE historico_productos
     SET product_id = p_product_id, factor = p_factor, estado = p_estado, liga_origen = p_origen,
         mismo_codigo = EXISTS (SELECT 1 FROM products n WHERE n.id = p_product_id AND historico_codigo(n.codigo_barras) = v.codigo_norm),
         corregido_por = p_quien, corregido_at = now(), updated_at = now()
   WHERE id = p_id;
  -- Un Mín/Máx ya corregido sigue al producto, en las unidades del catálogo.
  IF p_estado IN ('segura', 'probable', 'equivalente') THEN
    SELECT * INTO m FROM historico_minmax WHERE producto_id = p_id AND max_corregido IS NOT NULL;
    IF FOUND THEN
      UPDATE historico_minmax SET min_corregido = floor(m.min_corregido * p_factor), max_corregido = ceil(m.max_corregido * p_factor),
             corregido_por = m.corregido_por, corregido_at = m.corregido_at
       WHERE branch_id = v.branch_id AND product_id = p_product_id AND max_corregido IS NULL;
      IF NOT FOUND THEN
        INSERT INTO historico_minmax (branch_id, product_id, origen, min_corregido, max_corregido, corregido_por, corregido_at)
        VALUES (v.branch_id, p_product_id, 'persona', floor(m.min_corregido * p_factor), ceil(m.max_corregido * p_factor), m.corregido_por, m.corregido_at)
        ON CONFLICT (branch_id, product_id) DO NOTHING;
      END IF;
      DELETE FROM historico_minmax WHERE id = m.id;
    END IF;
  END IF;
END $f$;

-- Lo que usa la pantalla para confirmar, corregir o quitar una liga.
CREATE FUNCTION public.historico_ligar(p_id bigint, p_product_id integer, p_factor double precision DEFAULT NULL, p_equivalente boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v historico_productos;
BEGIN
  IF NOT (puede_ver_reportes_privados() AND auth_no_bloqueado()) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  -- Primero la sucursal, en el mismo orden que la pasada automática.
  PERFORM 1 FROM historico_sucursal WHERE branch_id = (SELECT branch_id FROM historico_productos WHERE id = p_id) FOR UPDATE;
  SELECT * INTO v FROM historico_productos WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
  IF p_product_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM products WHERE id = p_product_id) THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
    IF p_factor IS NULL OR NOT (p_factor > 0 AND p_factor <= 10000) THEN RAISE EXCEPTION 'UNIDAD_REQUERIDA'; END IF;
  END IF;
  PERFORM historico_poner_liga(p_id, p_product_id, CASE WHEN p_product_id IS NOT NULL THEN p_factor END,
                            CASE WHEN p_product_id IS NULL THEN 'sin_producto' WHEN p_equivalente THEN 'equivalente' ELSE 'segura' END, 'persona', auth_employee_id());
  PERFORM historico_recalcular(v.branch_id, array_remove(ARRAY[v.product_id, p_product_id], NULL), ARRAY[p_id]);
  INSERT INTO audit_logs (user_id, action, target_id, details, source, branch_id)
  VALUES (auth_employee_id(), 'DATOS_ANTERIORES_LIGA', p_id::text,
          jsonb_build_object('antes', jsonb_build_object('product_id', v.product_id, 'factor', v.factor, 'estado', v.estado),
                             'product_id', p_product_id, 'factor', p_factor, 'equivalente', coalesce(p_equivalente, false)), 'ADMIN_PANEL', NULL);
END $f$;

-- Corrige o confirma un Mín/Máx propuesto. Sin números, queda el calculado.
CREATE FUNCTION public.historico_minmax_corregir(p_id bigint, p_min integer, p_max integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v historico_minmax;
BEGIN
  IF NOT (puede_ver_reportes_privados() AND auth_no_bloqueado()) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT * INTO v FROM historico_minmax WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
  IF (p_min IS NULL) <> (p_max IS NULL) OR p_min < 0 OR p_max < p_min OR p_max > 100000 THEN RAISE EXCEPTION 'MINMAX_NO_VALIDO'; END IF;
  UPDATE historico_minmax SET min_corregido = p_min, max_corregido = p_max, revisar = false, updated_at = now(),
         corregido_por = CASE WHEN p_max IS NOT NULL THEN auth_employee_id() END, corregido_at = CASE WHEN p_max IS NOT NULL THEN now() END
   WHERE id = p_id;
  IF p_max IS NULL AND v.origen = 'persona' THEN DELETE FROM historico_minmax WHERE id = p_id; END IF;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'DATOS_ANTERIORES_MINMAX', p_id::text,
          jsonb_build_object('product_id', v.product_id, 'producto_id', v.producto_id, 'min', p_min, 'max', p_max,
                             'antes', jsonb_build_object('min', v.min_corregido, 'max', v.max_corregido)), 'ADMIN_PANEL');
END $f$;

-- Lecturas. Corren con los permisos de quien pregunta: la política decide.
CREATE FUNCTION public.historico_resumen() RETURNS json
LANGUAGE sql STABLE SET search_path = public, extensions AS $f$
  WITH serv AS (
    SELECT x.venta_id, sum(x.monto) AS s FROM historico_venta_lineas x WHERE x.servicio IS NOT NULL GROUP BY 1
  ), v AS (
    SELECT to_char(v.fecha, 'YYYY-MM') AS mes, v.vendedor_id, count(*) AS n, sum(v.total) AS t, sum(coalesce(s.s, 0)) AS s
      FROM historico_ventas v LEFT JOIN serv s ON s.venta_id = v.id GROUP BY 1, 2
  )
  SELECT json_build_object(
    'cargado_at', (SELECT max(cargado_at) FROM historico_sucursal),
    'desde', (SELECT min(fecha) FROM historico_ventas), 'hasta', (SELECT max(fecha) FROM historico_ventas),
    'ventas', (SELECT coalesce(sum(n), 0) FROM v), 'total', (SELECT coalesce(sum(t), 0) FROM v),
    'servicios', (SELECT round(coalesce(sum(s), 0)::numeric, 2) FROM v),
    'meses', (SELECT coalesce(json_agg(q ORDER BY q.mes), '[]') FROM (
        SELECT coalesce(a.mes, c.mes) AS mes, coalesce(a.ventas, 0) AS ventas, coalesce(a.total, 0) AS total, coalesce(a.servicios, 0) AS servicios, coalesce(c.compras, 0) AS compras
          FROM (SELECT mes, sum(n) AS ventas, sum(t) AS total, round(sum(s)::numeric, 2) AS servicios FROM v GROUP BY 1) a
          FULL JOIN (SELECT to_char(fecha, 'YYYY-MM') AS mes, round(sum(cantidad * costo), 2) AS compras FROM historico_compras GROUP BY 1) c ON c.mes = a.mes) q),
    'vendedores', (SELECT coalesce(json_agg(q ORDER BY q.total DESC), '[]') FROM (
        SELECT d.id, d.nombre, sum(v.n) AS ventas, sum(v.t) AS total, round(sum(v.s)::numeric, 2) AS servicios,
               json_object_agg(v.mes, round((v.t - v.s)::numeric, 2)) AS por_mes
          FROM v JOIN historico_vendedores d ON d.id = v.vendedor_id GROUP BY d.id, d.nombre) q),
    'proveedores', (SELECT coalesce(json_agg(q), '[]') FROM (
        SELECT proveedor, count(DISTINCT compra) AS compras, round(sum(cantidad * costo), 2) AS total, max(fecha) AS ultima
          FROM historico_compras GROUP BY 1 ORDER BY 3 DESC) q));
$f$;

CREATE FUNCTION public.historico_productos_lista() RETURNS json
LANGUAGE sql STABLE SET search_path = public, extensions AS $f$
  WITH hoy AS (SELECT branch_id, ultima_venta FROM historico_sucursal),
  s AS (
    SELECT x.producto_id, sum(x.cantidad * x.multiplicador) FILTER (WHERE v.fecha > h.ultima_venta - 180) AS u, sum(x.monto) FILTER (WHERE v.fecha > h.ultima_venta - 180) AS t,
           sum(x.monto) AS todo, max(v.fecha) AS ultima
      FROM historico_venta_lineas x JOIN historico_ventas v ON v.id = x.venta_id JOIN hoy h ON h.branch_id = v.branch_id
     WHERE x.producto_id IS NOT NULL GROUP BY 1
  ), c AS (
    SELECT DISTINCT ON (producto_id) producto_id, fecha, proveedor, costo FROM historico_compras ORDER BY producto_id, fecha DESC, numero DESC
  )
  SELECT coalesce(json_agg(to_json(q)), '[]'::json) FROM (
    SELECT p.id, p.codigo, p.nombre, p.costo, p.precio, p.vigente, p.estado, p.product_id, p.factor, p.mismo_codigo, p.liga_origen, p.corregido_por, p.corregido_at,
           n.nombre AS producto, l.nombre AS laboratorio,
           round((coalesce(s.u, 0) / 6)::numeric, 1) AS unidades_mes, round((coalesce(s.t, 0) / 6)::numeric, 2) AS venta_mes,
           round(coalesce(s.todo, 0)::numeric, 2) AS venta_total, s.ultima AS ultima_venta,
           c.fecha AS ultima_compra, c.proveedor, c.costo AS ultimo_costo
      FROM historico_productos p
      LEFT JOIN products n ON n.id = p.product_id LEFT JOIN laboratorios l ON l.id = n.laboratorio_id
      LEFT JOIN s ON s.producto_id = p.id LEFT JOIN c ON c.producto_id = p.id
     ORDER BY s.t DESC NULLS LAST, p.nombre) q;
$f$;

-- Ésta lee costos, que una sesión no alcanza: por eso lleva la guarda adentro.
CREATE FUNCTION public.historico_minmax_lista() RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $f$
BEGIN
  IF NOT (puede_ver_reportes_privados() AND auth_no_bloqueado()) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  RETURN (
  WITH e AS (
    SELECT p.branch_id, p.product_id, string_agg(p.nombre, ' / ' ORDER BY p.nombre) AS nombres, bool_or(p.estado = 'equivalente') AS equivalente
      FROM historico_productos p WHERE p.estado IN ('segura', 'probable', 'equivalente') AND p.product_id IS NOT NULL GROUP BY 1, 2
  )
  SELECT coalesce(json_agg(to_json(q)), '[]'::json) FROM (
    SELECT m.id, m.product_id, m.producto_id, coalesce(n.nombre, a.nombre) AS nombre, l.nombre AS laboratorio, e.nombres AS anteriores,
           a.estado, m.origen, m.dias, m.agotado, m.revisar, coalesce(e.equivalente, false) AS equivalente,
           round((m.unidades / 6)::numeric, 1) AS unidades_mes, round(m.venta / 6, 2) AS venta_mes,
           m.min_calc, m.max_calc, m.min_corregido, m.max_corregido, m.corregido_por, m.corregido_at,
           coalesce(m.min_corregido, m.min_calc) AS min, coalesce(m.max_corregido, m.max_calc) AS max,
           s.min_units AS min_referencia, s.max_units AS max_referencia, s.erp_sucursal_id AS referencia, m.sucursales, coalesce(k.costo, a.costo) AS costo
      FROM historico_minmax m JOIN historico_sucursal b ON b.branch_id = m.branch_id
      LEFT JOIN products n ON n.id = m.product_id LEFT JOIN laboratorios l ON l.id = n.laboratorio_id
      LEFT JOIN historico_productos a ON a.id = m.producto_id
      LEFT JOIN e ON e.branch_id = m.branch_id AND e.product_id = m.product_id
      LEFT JOIN product_stock_params s ON s.erp_sucursal_id = coalesce(m.referencia_erp_id, b.referencias[1]) AND s.erp_product_id = m.product_id
      LEFT JOIN LATERAL (SELECT round((r.costo / r.factor)::numeric, 4) AS costo FROM product_precios r
                          WHERE r.product_id = m.product_id AND r.costo > 0 AND r.factor > 0 ORDER BY r.activo DESC NULLS LAST, r.factor LIMIT 1) k ON true
     ORDER BY m.venta DESC NULLS LAST, 4) q);
END $f$;

-- Un producto del histórico: sus ventas por mes y sus compras.
CREATE FUNCTION public.historico_producto_detalle(p_id bigint) RETURNS json
LANGUAGE sql STABLE SET search_path = public, extensions AS $f$
  SELECT json_build_object(
    'meses', (SELECT coalesce(json_agg(q ORDER BY q.mes), '[]') FROM (
        SELECT to_char(v.fecha, 'YYYY-MM') AS mes, round(sum(x.cantidad * x.multiplicador)::numeric, 1) AS unidades, round(sum(x.monto)::numeric, 2) AS total
          FROM historico_venta_lineas x JOIN historico_ventas v ON v.id = x.venta_id WHERE x.producto_id = p_id GROUP BY 1) q),
    'compras', (SELECT coalesce(json_agg(q), '[]') FROM (
        SELECT fecha, proveedor, cantidad, costo FROM historico_compras WHERE producto_id = p_id ORDER BY fecha DESC, numero DESC LIMIT 100) q));
$f$;

-- El permiso de la pantalla, para los cargos de administración. Los datos los
-- cuida la política de arriba, no este permiso.
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit)
SELECT r.id, 'datos_anteriores', true, true FROM public.roles r
 WHERE r.name = ANY (public.cargos_de_administracion())
   AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.module_key = 'datos_anteriores');

DO $m$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['historico_codigo(text)', 'historico_recalcular(bigint,integer[],bigint[])', 'historico_poner_liga(bigint,integer,double precision,text,text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['historico_ligar(bigint,integer,double precision,boolean)', 'historico_minmax_corregir(bigint,integer,integer)', 'historico_resumen()',
                           'historico_productos_lista()', 'historico_minmax_lista()', 'historico_producto_detalle(bigint)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END $m$;
NOTIFY pgrst, 'reload schema';
