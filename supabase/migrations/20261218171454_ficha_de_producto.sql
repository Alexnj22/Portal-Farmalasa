SET lock_timeout = '5s';

-- Ficha de producto (3.0, contrato con Diseño, 2026-12-18).
--
-- Una función por sección, cada una devuelve {permitido, datos}: `datos` es
-- NULL cuando no se permite. El costo sale sólo con `auth_ve_costos()`.
-- `p_branch` es la sucursal de la persona. Qué ventas ve no lo decide el
-- parámetro sino `alcance_de_ventas()`: una sala ve sólo la suya aunque mande
-- otra. Con alcance de red, una sucursal que no vende (Administración, Bodega)
-- o NULL muestra la red; si no, la red sale igual en `por_sucursal`.
-- Precios: dos presentaciones activas del mismo tipo y factor son filas
-- distintas del catálogo (791 productos así en prod, 2026-12-18) y la venta
-- no guarda cuál se cobró: no se esconde ninguna, se marcan con `repetida`.
--
-- INVOKER salvo dos, y por la misma razón: el costo vive en columnas que
-- `authenticated` no puede leer (regla «el costo sólo con el permiso de
-- Permisos»), así que una función INVOKER no lo alcanza ni con permiso.
--   · `ficha_costos_de_presentaciones`: DEFINER chiquita que devuelve el costo
--     por presentación sólo con `auth_ve_costos()`.
--   · `ficha_ventas`: DEFINER con `alcance_de_ventas()` (el patrón de las
--     funciones que leen ventas), y el costo sólo con `auth_ve_costos()`.
--   · `ficha_compras`: DEFINER; exige Compras Y `auth_ve_costos()`.

-- ── Quién ve qué sección. Una sola vez, la leen todas. ────────────────────
CREATE OR REPLACE FUNCTION public.ficha_permisos()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ve   boolean := coalesce((SELECT public.auth_no_bloqueado()), false);
  v_cat  boolean;
BEGIN
  IF NOT v_ve THEN
    RETURN jsonb_build_object('precios', false, 'existencia', false, 'ventas', false, 'minmax', false,
                              'compras', false, 'para-vender', false, 'datos', false);
  END IF;
  v_cat := EXISTS (SELECT 1 FROM unnest(ARRAY['productos', 'dash_consulta_precios', 'preventa']) m
                    WHERE public.auth_has_module_permission(m, 'can_view'));
  RETURN jsonb_build_object(
    'precios', v_cat,
    -- La misma lista que la policy de `inventory`: si la policy no deja leer,
    -- la sección no sale.
    'existencia', EXISTS (SELECT 1 FROM unnest(ARRAY['inventario', 'dash_inv_search', 'dash_inv_movement', 'traslados',
                                                      'dash_traslados', 'conteo_inventario', 'minmax', 'dash_minmax_req',
                                                      'pedidos', 'gestion_stock', 'ventas', 'sync_health', 'requests']) m
                           WHERE public.auth_has_module_permission(m, 'can_view')),
    'ventas', coalesce((SELECT a.puede FROM public.alcance_de_ventas() a), false),
    'minmax', coalesce(public.auth_has_module_permission('minmax', 'can_view'), false),
    'compras', (coalesce(public.auth_has_module_permission('compras', 'can_view'), false)
                OR coalesce(public.auth_has_module_permission('cargar_compra', 'can_view'), false))
               AND coalesce(public.auth_ve_costos(), false),
    'para-vender', coalesce(public.auth_has_module_permission('preventa', 'can_view'), false),
    'datos', v_cat);
END $function$;

-- ── Costo por presentación: DEFINER, sólo con permiso de costos. ─────────
CREATE OR REPLACE FUNCTION public.ficha_costos_de_presentaciones(p_product integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT coalesce(public.auth_ve_costos(), false) THEN RETURN NULL; END IF;
  RETURN (SELECT jsonb_object_agg(pp.id_presentacion::text, pp.costo)
            FROM public.product_precios pp
           WHERE pp.product_id = p_product AND pp.activo AND pp.costo IS NOT NULL);
END $function$;

-- ── Cabeza, precios y existencia (lo que se pinta primero). ──────────────
CREATE OR REPLACE FUNCTION public.ficha_de_producto(p_product integer, p_branch bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_perm   jsonb := public.ficha_permisos();
  v_erp    integer;
  v_costos jsonb;
  v_cab    json;
  v_precio json;
  v_exis   json;
BEGIN
  SELECT json_build_object(
           'id', p.id, 'nombre', p.nombre, 'codigo_barras', p.codigo_barras, 'laboratorio', l.nombre,
           'foto_url', p.foto_url, 'es_antibiotico', coalesce(p.es_antibiotico, false),
           'requiere_receta', coalesce(p.requiere_receta, false), 'regulado', coalesce(p.regulado, false),
           'perecedero', coalesce(p.perecedero, false),
           'principio_activo', coalesce(
             (SELECT string_agg(btrim(a.nombre || coalesce(' ' || nullif(btrim(a.concentracion), ''), '')), ' + '
                                ORDER BY a.orden NULLS LAST, a.id)
                FROM public.product_active_principles a WHERE a.product_id = p.id),
             nullif(btrim(p.principio_activo), '')))
    INTO v_cab
    FROM public.products p LEFT JOIN public.laboratorios l ON l.id = p.laboratorio_id
   WHERE p.id = p_product;
  IF v_cab IS NULL THEN RETURN NULL; END IF;

  SELECT m.erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map m WHERE m.branch_id = p_branch;

  IF (v_perm->>'precios')::boolean THEN
    v_costos := public.ficha_costos_de_presentaciones(p_product);
    -- `repetida`: el catálogo tiene OTRA presentación activa del mismo tipo y
    -- factor (791 productos el 2026-12-18). No se esconde ninguna: no hay dato
    -- que diga cuál cobra la caja. Van con su id para distinguirlas.
    SELECT coalesce(json_agg(json_build_object(
             'id_presentacion', x.id_presentacion, 'descripcion', x.descripcion, 'repetida', x.iguales > 1,
             'presentacion', x.presentacion, 'factor', x.factor,
             'vineta', x.vineta, 'vip', x.vip, 'clinica', x.clinica, 'mayoreo', x.mayoreo,
             'costo', x.costo,
             'margen_pct', CASE WHEN x.costo > 0 AND x.vineta > 0 THEN round((x.vineta - x.costo) / x.vineta * 100, 1) END)
           ORDER BY x.factor, x.id_presentacion), '[]'::json)
      INTO v_precio
      FROM (SELECT pp.id_presentacion, pp.descripcion, coalesce(pr.tipo, pp.descripcion) presentacion,
                   coalesce(pp.factor, 1) factor, pp.vineta, pp.vip, pp.clinica, pp.mayoreo,
                   (v_costos->>pp.id_presentacion::text)::numeric costo,
                   count(*) OVER (PARTITION BY coalesce(pr.tipo, pp.descripcion), coalesce(pp.factor, 1)) iguales
              FROM public.product_precios pp
              LEFT JOIN public.presentaciones pr ON pr.id = pp.id_presentacion
             WHERE pp.product_id = p_product AND pp.activo AND pp.vineta > 0) x;
  END IF;

  IF (v_perm->>'existencia')::boolean THEN
    SELECT coalesce(json_agg(json_build_object(
             'branch_id', s.branch_id, 'sucursal', s.sucursal, 'es_bodega', s.es_bodega,
             'existencia', s.existencia, 'lotes', s.lotes)
           ORDER BY (s.erp_sucursal_id = v_erp) DESC NULLS LAST, s.es_bodega, s.sucursal), '[]'::json)
      INTO v_exis
      FROM (
        SELECT m.erp_sucursal_id, m.branch_id, coalesce(b.name, m.nombre) sucursal, coalesce(m.es_bodega, false) es_bodega,
               sum(i.cantidad)::int existencia,
               json_agg(json_build_object('lote', i.lote, 'vence', i.fecha_vencimiento, 'existencia', i.cantidad)
                        ORDER BY i.fecha_vencimiento NULLS LAST, i.lote) lotes
          FROM public.inventory i
          JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id
          LEFT JOIN public.branches b ON b.id = m.branch_id
         WHERE i.erp_product_id = p_product AND NOT coalesce(i.is_vencidos, false) AND i.cantidad > 0
         GROUP BY 1, 2, 3, 4
      ) s;
  END IF;

  RETURN json_build_object(
    'secciones', (SELECT coalesce(json_agg(s ORDER BY o), '[]'::json)
                    FROM unnest(ARRAY['precios', 'existencia', 'ventas', 'minmax', 'compras', 'para-vender', 'datos'])
                         WITH ORDINALITY x(s, o)
                   WHERE (v_perm->>s)::boolean),
    'cabeza', v_cab,
    'precios', json_build_object('permitido', (v_perm->>'precios')::boolean, 'datos', v_precio),
    'existencia', json_build_object('permitido', (v_perm->>'existencia')::boolean, 'datos', v_exis));
END $function$;

-- ── Ventas: DEFINER con el alcance de ventas. ────────────────────────────
-- Una sala ve sólo la suya. Con alcance de red: `p_branch` si es una sucursal
-- que vende; si no (o NULL), la red — y lo dice en `alcance`, no lo supone.
CREATE OR REPLACE FUNCTION public.ficha_ventas(p_product integer, p_branch bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_puede  boolean; v_sala integer; v_rama bigint; v_costos boolean := coalesce(public.auth_ve_costos(), false);
  v_desde  date := (date_trunc('month', (now() AT TIME ZONE 'America/El_Salvador')::date) - interval '12 months')::date;
  v_hoy    date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_res    json;
BEGIN
  SELECT a.puede, a.sala INTO v_puede, v_sala FROM public.alcance_de_ventas() a;
  IF NOT coalesce(v_puede, false) THEN
    RETURN json_build_object('permitido', false, 'datos', NULL);
  END IF;
  -- La sala manda sobre lo que se pida.
  -- Quien tiene alcance de red y manda una sucursal que no vende (Administración,
  -- Bodega) ve la red: filtrar a esa sucursal daba «sin ventas» en un producto
  -- que vende (medido el 2026-12-18 con la cuenta de Gerente General, sala 32).
  v_rama := coalesce(v_sala, CASE WHEN EXISTS (SELECT 1 FROM public.erp_sucursal_map m
                                                WHERE m.branch_id = p_branch AND NOT coalesce(m.es_bodega, false))
                                  THEN p_branch END);

  -- venta-a-mano: no, usa venta_valida.
  WITH fv AS MATERIALIZED (
    SELECT s.branch_id, s.fecha, it.cantidad * coalesce(it.factor_unidades, 1) unidades, it.total_linea total,
           CASE WHEN v_costos THEN it.cantidad * it.costo_unitario END costo
      FROM public.sales_invoice_items it
      JOIN public.sales_invoices s ON s.id = it.invoice_id
     WHERE it.erp_product_id = p_product AND s.fecha >= v_desde AND public.venta_valida(s.estado)
       AND (v_sala IS NULL OR s.branch_id = v_sala)
  )
  SELECT json_build_object(
    'alcance', CASE WHEN v_rama IS NULL THEN 'red' ELSE 'sucursal' END,
    'branch_id', v_rama,
    'por_dia', (SELECT coalesce(json_agg(json_build_object('fecha', d::date, 'unidades', coalesce(x.u, 0), 'total', coalesce(x.t, 0)) ORDER BY d), '[]'::json)
                  FROM generate_series(v_hoy - 29, v_hoy, interval '1 day') d
                  LEFT JOIN (SELECT fecha, sum(unidades) u, round(sum(total), 2) t FROM fv
                              WHERE v_rama IS NULL OR branch_id = v_rama GROUP BY fecha) x ON x.fecha = d::date),
    'por_mes', (SELECT coalesce(json_agg(json_build_object(
                         'mes', to_char(m, 'YYYY-MM'), 'unidades', coalesce(x.u, 0), 'total', coalesce(x.t, 0),
                         'costo', CASE WHEN v_costos THEN x.c END,
                         'utilidad', CASE WHEN v_costos AND x.c IS NOT NULL THEN round(x.t - x.c, 2) END) ORDER BY m), '[]'::json)
                  FROM generate_series(v_desde, v_hoy, interval '1 month') m
                  LEFT JOIN (SELECT date_trunc('month', fecha) mes, sum(unidades) u, round(sum(total), 2) t,
                                    round(sum(costo), 2) c
                               FROM fv WHERE v_rama IS NULL OR branch_id = v_rama GROUP BY 1) x ON x.mes = m),
    'por_sucursal', (SELECT coalesce(json_agg(json_build_object('branch_id', x.branch_id, 'sucursal', b.name,
                                                               'unidades', x.u, 'total', x.t) ORDER BY x.t DESC), '[]'::json)
                       FROM (SELECT branch_id, sum(unidades) u, round(sum(total), 2) t FROM fv GROUP BY 1) x
                       LEFT JOIN public.branches b ON b.id = x.branch_id))
    INTO v_res;
  RETURN json_build_object('permitido', true, 'datos', v_res);
END $function$;

-- ── Mín·Máx por sucursal. ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ficha_minmax(p_product integer, p_branch bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_erp integer; v_res json;
BEGIN
  IF NOT (public.ficha_permisos()->>'minmax')::boolean THEN
    RETURN json_build_object('permitido', false, 'datos', NULL);
  END IF;
  SELECT m.erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map m WHERE m.branch_id = p_branch;
  SELECT coalesce(json_agg(json_build_object(
           'branch_id', m.branch_id, 'sucursal', coalesce(b.name, m.nombre),
           'minimo', coalesce(p.manual_min, p.min_units), 'maximo', coalesce(p.manual_max, p.max_units),
           'velocidad', p.daily_velocity, 'abc', p.abc_class, 'xyz', p.demand_variability,
           'en_revision', p.draft_status = 'pending')
         ORDER BY (p.erp_sucursal_id = v_erp) DESC NULLS LAST, coalesce(m.es_bodega, false), coalesce(b.name, m.nombre)), '[]'::json)
    INTO v_res
    FROM public.product_stock_params p
    JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = p.erp_sucursal_id
    LEFT JOIN public.branches b ON b.id = m.branch_id
   WHERE p.erp_product_id = p_product AND NOT coalesce(p.is_hidden, false);
  RETURN json_build_object('permitido', true, 'datos', v_res);
END $function$;

-- ── Compras y cambios de precio: DEFINER; Compras Y permiso de costos. ───
CREATE OR REPLACE FUNCTION public.ficha_compras(p_product integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (public.ficha_permisos()->>'compras')::boolean THEN
    RETURN json_build_object('permitido', false, 'datos', NULL);
  END IF;
  RETURN json_build_object('permitido', true, 'datos', json_build_object(
    'compras', (SELECT coalesce(json_agg(json_build_object(
                         'fecha', c.fecha_documento, 'proveedor', c.proveedor_nombre, 'documento', c.numero_documento,
                         'unidades', c.unidades, 'costo_unidad', c.costo_unidad)
                       ORDER BY c.fecha_documento DESC, c.id DESC), '[]'::json)
                  FROM (SELECT * FROM public.compra_registro
                         WHERE erp_product_id = p_product AND coalesce(unidades, 0) <> 0
                         ORDER BY fecha_documento DESC, id DESC LIMIT 30) c),
    'precios', (SELECT coalesce(json_agg(json_build_object(
                         'fecha', x.created_at, 'presentacion', coalesce(pr.tipo, pp.descripcion), 'campo', x.lista,
                         'antes', x.antes, 'despues', x.despues, 'por_id', x.empleado_id, 'por', e.nombre_corto)
                       ORDER BY x.created_at DESC, x.id DESC), '[]'::json)
                  FROM (SELECT * FROM public.precio_cambios WHERE product_id = p_product
                         ORDER BY created_at DESC, id DESC LIMIT 30) x
                  LEFT JOIN public.product_precios pp ON pp.product_id = x.product_id AND pp.id_presentacion = x.id_presentacion
                  LEFT JOIN public.presentaciones pr ON pr.id = x.id_presentacion
                  LEFT JOIN public.employees e ON e.id = x.empleado_id)));
END $function$;

-- ── Para la venta: alternativas con el criterio de la preventa. ──────────
-- `para_que_sirve` y `dosis` no tienen de dónde salir todavía: van NULL.
CREATE OR REPLACE FUNCTION public.ficha_para_la_venta(p_product integer, p_branch bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_alt json := '[]'::json;
BEGIN
  IF NOT (public.ficha_permisos()->>'para-vender')::boolean THEN
    RETURN json_build_object('permitido', false, 'datos', NULL);
  END IF;
  -- Sin sucursal propia no hay existencia de dónde sugerir. Las alternativas
  -- deciden por su cuenta si esa persona puede ver la preventa de ESA
  -- sucursal; si no, la lista queda vacía en vez de romper la ficha.
  IF p_branch IS NOT NULL THEN
    BEGIN
      SELECT coalesce(json_agg(json_build_object('id', (a->>'id')::int, 'nombre', a->>'nombre',
                                                 'precio', (a->>'precio')::numeric, 'existencia', (a->>'existencia')::numeric)
                               ORDER BY o), '[]'::json)
        INTO v_alt
        FROM json_array_elements(public.preventa_alternativas(p_branch, p_product)) WITH ORDINALITY t(a, o);
    EXCEPTION WHEN insufficient_privilege THEN
      v_alt := '[]'::json;
    END;
  END IF;
  RETURN json_build_object('permitido', true, 'datos',
    json_build_object('para_que_sirve', NULL, 'dosis', NULL, 'alternativas', v_alt));
END $function$;

-- ── Datos: otras marcas de la misma molécula, códigos y ubicaciones. ─────
CREATE OR REPLACE FUNCTION public.ficha_datos(p_product integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_clave text;
BEGIN
  IF NOT (public.ficha_permisos()->>'datos')::boolean THEN
    RETURN json_build_object('permitido', false, 'datos', NULL);
  END IF;
  -- La misma llave que la preventa (`preventa_alternativas`): el principio
  -- activo del producto, normalizado. Sale de `products`, que toda persona con
  -- esta sección puede leer.
  SELECT upper(regexp_replace(btrim(public.f_unaccent(p.principio_activo)), '\s+', ' ', 'g')) INTO v_clave
    FROM public.products p WHERE p.id = p_product;
  IF length(v_clave) < 3 OR v_clave IN ('NO APLICA', 'INSUMO') THEN v_clave := NULL; END IF;
  RETURN json_build_object('permitido', true, 'datos', json_build_object(
    'marcas', (SELECT coalesce(json_agg(DISTINCT l.nombre ORDER BY l.nombre), '[]'::json)
                 FROM public.products p JOIN public.laboratorios l ON l.id = p.laboratorio_id
                WHERE v_clave IS NOT NULL AND p.activo IS DISTINCT FROM false AND p.principio_activo IS NOT NULL
                  AND upper(regexp_replace(btrim(public.f_unaccent(p.principio_activo)), '\s+', ' ', 'g')) = v_clave),
    'codigos', (SELECT coalesce(json_agg(json_build_object('tipo', c.tipo, 'codigo', c.codigo) ORDER BY c.o, c.codigo), '[]'::json)
                  FROM (SELECT DISTINCT ON (upper(x.codigo)) x.tipo, x.codigo, x.o FROM (
                          SELECT 'barras' tipo, p.codigo_barras codigo, 1 o FROM public.products p WHERE p.id = p_product
                          UNION ALL SELECT 'presentacion', pp.codigo, 2 FROM public.producto_presentaciones pp
                                     WHERE pp.product_id = p_product AND NOT coalesce(pp.oculta, false)
                          UNION ALL SELECT 'adicional', pc.codigo, 3 FROM public.producto_codigos pc WHERE pc.product_id = p_product
                        ) x WHERE nullif(btrim(x.codigo), '') IS NOT NULL
                        ORDER BY upper(x.codigo), x.o) c),
    'ubicaciones', (SELECT coalesce(json_agg(json_build_object(
                             'branch_id', u.branch_id, 'sucursal', b.name,
                             'ubicacion', coalesce(nullif(btrim(u.ubicacion), ''),
                                                   nullif(concat_ws(' · ', 'Vitrina ' || nullif(u.vitrina, ''), 'Estante ' || nullif(u.estante, ''),
                                                                    'Peldaño ' || nullif(u.peldano, '')), '')))
                           ORDER BY b.name), '[]'::json)
                      FROM public.product_locations u LEFT JOIN public.branches b ON b.id = u.branch_id
                     WHERE u.product_id = p_product)));
END $function$;

REVOKE EXECUTE ON FUNCTION public.ficha_permisos(), public.ficha_costos_de_presentaciones(integer),
  public.ficha_de_producto(integer, bigint), public.ficha_ventas(integer, bigint), public.ficha_minmax(integer, bigint),
  public.ficha_compras(integer), public.ficha_para_la_venta(integer, bigint), public.ficha_datos(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ficha_permisos(), public.ficha_costos_de_presentaciones(integer),
  public.ficha_de_producto(integer, bigint), public.ficha_ventas(integer, bigint), public.ficha_minmax(integer, bigint),
  public.ficha_compras(integer), public.ficha_para_la_venta(integer, bigint), public.ficha_datos(integer) TO authenticated, service_role;
