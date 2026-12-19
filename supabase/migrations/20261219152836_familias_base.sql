-- Familias de productos — etapa A: la base de los 4 niveles, la propuesta y la
-- confirmación. NO cambia ningún cálculo: Mín/Máx y pedido siguen idénticos
-- (eso es la etapa B, que mueve `calculate_stock_params` y el 40 % de
-- `get_pedido_preview` juntos).
--
-- Usuario, 2026-12-19: «ESO ME GUSTA DE "FAMILIAS" ASI SE ENVIA DEL QUE SE
-- TIENE DISPONIBLE, Y SE CALCULA TAMBIEN SEGUN ESO»; «QUIERO QUE TENGAMOS ALGO
-- SUPER COMPLETO, A NIVEL DE CADENA DE FARMACIAS GRANDE»; «SI, HAGAMOS TODO».
--
-- Los 4 niveles: medicamento (E3) → familia → variante (E2) → empaque, que es
-- el producto de hoy (lo que se escanea, factura y lleva kardex). El producto
-- NO cambia: la familia vive en tablas aparte —nada de ALTER sobre `products`,
-- que es tabla caliente— y un producto sin familia se comporta igual que hoy.
--
-- `unidades_base` NUNCA se adivina: la propuesta lo sugiere y Compras lo
-- confirma. «Forte x16» se maneja por caja → 16; «Forte x48» por tableta → 1.
--
-- Permisos: se ve con `productos` can_view y se escribe con
-- `productos_editar_datos` can_edit (Jefe/a de Compras y la administración).
--
-- El empaque sin existencia en la red NO se desactiva solo (usuario,
-- 2026-12-19: «LUEGO QUE YA ESTE TODO EN EL PORTAL DEFINIREMOS COMO HACER
-- ESO»): `familia_para_desactivar()` sólo arma la lista.
SET lock_timeout = '5s';

-- ── Configuración (una fila) ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.familias_config (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- apagado | observar (el pedido muestra lo que haría la familia sin usarlo) | exigir
  modo text NOT NULL DEFAULT 'observar' CHECK (modo IN ('apagado', 'observar', 'exigir')),
  -- «Precio fuera de línea»: ± sobre la mediana del precio por unidad base.
  precio_tolerancia numeric NOT NULL DEFAULT 0.15 CHECK (precio_tolerancia > 0 AND precio_tolerancia < 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.familias_config (id) VALUES (1) ON CONFLICT DO NOTHING;

-- ── Nivel 1: medicamento (E3; vacía hasta que el regente valide reglas) ────
CREATE TABLE IF NOT EXISTS public.medicamentos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre text NOT NULL,
  principio_activo_norm text,
  forma text,
  concentracion text,
  validado_por uuid REFERENCES public.employees(id),
  validado_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Nivel 2: familia ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.familias (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre text NOT NULL CHECK (length(btrim(nombre)) BETWEEN 3 AND 120),
  laboratorio_id integer,
  medicamento_id bigint REFERENCES public.medicamentos(id),
  unidad_base text NOT NULL CHECK (unidad_base IN ('tableta', 'capsula', 'ml', 'g', 'sobre', 'ampolla', 'unidad', 'otro')),
  estado text NOT NULL DEFAULT 'confirmada' CHECK (estado IN ('confirmada', 'pausada')),
  confirmada_por uuid NOT NULL REFERENCES public.employees(id),
  confirmada_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS familias_medicamento_idx ON public.familias (medicamento_id);
CREATE INDEX IF NOT EXISTS familias_laboratorio_idx ON public.familias (laboratorio_id);

-- ── Nivel 3: variante (E2; sabor, talla, color) ────────────────────────────
CREATE TABLE IF NOT EXISTS public.familia_variantes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  familia_id bigint NOT NULL REFERENCES public.familias(id),
  nombre text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (familia_id, nombre)
);

-- ── Nivel 4: el empaque (el producto de hoy) dentro de su familia ──────────
CREATE TABLE IF NOT EXISTS public.producto_familia (
  product_id integer PRIMARY KEY,
  familia_id bigint NOT NULL REFERENCES public.familias(id),
  variante_id bigint REFERENCES public.familia_variantes(id),
  -- Cuántas unidades base trae UNA unidad del producto.
  unidades_base numeric NOT NULL CHECK (unidades_base > 0 AND unidades_base <= 100000),
  origen text NOT NULL CHECK (origen IN ('propuesta', 'a_mano', 'es_nuevo')),
  confirmado_por uuid NOT NULL REFERENCES public.employees(id),
  confirmado_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS producto_familia_familia_idx ON public.producto_familia (familia_id);
CREATE INDEX IF NOT EXISTS producto_familia_variante_idx ON public.producto_familia (variante_id);

-- «Es nuevo» en compras: ¿reemplaza a otro producto?
CREATE TABLE IF NOT EXISTS public.producto_reemplazo (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nuevo_id integer NOT NULL,
  viejo_id integer NOT NULL CHECK (viejo_id <> nuevo_id),
  confirmado_por uuid NOT NULL REFERENCES public.employees(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (nuevo_id, viejo_id)
);
CREATE INDEX IF NOT EXISTS producto_reemplazo_viejo_idx ON public.producto_reemplazo (viejo_id);

-- Quién unió, separó o cambió qué. Historial de negocio: no se purga ni se borra.
CREATE TABLE IF NOT EXISTS public.familia_historial (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  familia_id bigint REFERENCES public.familias(id),
  product_id integer,
  accion text NOT NULL CHECK (accion IN ('confirmar', 'agregar', 'separar', 'unidades', 'pausar', 'reanudar', 'reemplazo')),
  antes jsonb,
  despues jsonb,
  por uuid NOT NULL REFERENCES public.employees(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS familia_historial_familia_idx ON public.familia_historial (familia_id);
CREATE INDEX IF NOT EXISTS familia_historial_producto_idx ON public.familia_historial (product_id);

-- El Mín/Máx de la FAMILIA por sucursal, en unidades base. Lo llena la etapa B.
CREATE TABLE IF NOT EXISTS public.familia_minmax (
  familia_id bigint NOT NULL REFERENCES public.familias(id),
  erp_sucursal_id integer NOT NULL,
  min_base numeric NOT NULL,
  max_base numeric NOT NULL,
  velocidad_base numeric,
  calculado_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (familia_id, erp_sucursal_id)
);

-- Una propuesta descartada no vuelve a salir (con la misma clave).
CREATE TABLE IF NOT EXISTS public.familia_propuesta_descartada (
  clave text PRIMARY KEY,
  por uuid NOT NULL REFERENCES public.employees(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── RLS: leer con `productos` can_view; escribir sólo por las funciones ────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['familias_config', 'medicamentos', 'familias', 'familia_variantes', 'producto_familia',
                           'producto_reemplazo', 'familia_historial', 'familia_minmax', 'familia_propuesta_descartada'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT public.auth_has_module_permission(''productos'', ''can_view'')))', t || '_select', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON public.%I FROM authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
END $$;

-- ── El nombre sin el tamaño, y la clase de unidad ──────────────────────────
-- «HEXETEC 250MG X 60 TABLETAS» → base «HEXETEC 250MG», clase tableta, 60.
-- La concentración (250MG) se queda: es parte de la familia. Sólo sale el
-- «X n unidad».
CREATE OR REPLACE FUNCTION public.familia_nombre_base(p_nombre text)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  t text := upper(extensions.unaccent(coalesce(p_nombre, '')));
  m text[];
  v_clase text;
BEGIN
  m := regexp_match(t, '\mX\s*(\d+(?:\.\d+)?)\s*([A-Z]+)?');
  IF m IS NULL THEN RETURN NULL; END IF;
  v_clase := CASE
    WHEN m[2] ~ '^(TAB|COMP|GRAG)' THEN 'tableta'
    WHEN m[2] ~ '^(CAP|PERLA)' THEN 'capsula'
    WHEN m[2] ~ '^(ML|CC)$' THEN 'ml'
    WHEN m[2] ~ '^(G|GR|GRS|GRAMOS)$' THEN 'g'
    WHEN m[2] ~ '^(SOBRE|SACHET|SBR)' THEN 'sobre'
    WHEN m[2] ~ '^AMP' THEN 'ampolla'
    WHEN m[2] IS NULL OR m[2] ~ '^(U|UND|UNDS|UNIDAD|UNIDADES|PZ|PIEZA|PIEZAS)$' THEN 'unidad'
    ELSE 'otro:' || m[2] END;
  RETURN jsonb_build_object(
    'base', btrim(regexp_replace(regexp_replace(t, '\mX\s*\d+(\.\d+)?\s*[A-Z]*\.?', ' ', 'g'), '\s+', ' ', 'g')),
    'clase', v_clase,
    'numero', m[1]::numeric);
END $function$;

-- ── La propuesta: mismo laboratorio, mismo nombre sin el tamaño, misma clase ─
-- No escribe. Deja fuera lo que ya está en una familia y lo descartado.
-- `unidades_base_sugerido`: si el producto ya tiene una presentación del
-- tamaño del nombre (se vende por pieza y la caja es otra presentación), 1;
-- si no, el número del nombre (se vende por caja o frasco).
CREATE OR REPLACE FUNCTION public.familia_propuestas()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH b AS (
      SELECT p.id, p.nombre, p.laboratorio_id, p.es_antibiotico, p.regulado, nb
        FROM public.products p
        CROSS JOIN LATERAL (SELECT public.familia_nombre_base(p.nombre) nb) x
       WHERE p.activo AND p.laboratorio_id IS NOT NULL AND nb IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.producto_familia pf WHERE pf.product_id = p.id)
    ), g AS (
      SELECT laboratorio_id, nb->>'base' base, nb->>'clase' clase,
             laboratorio_id || '|' || (nb->>'base') || '|' || (nb->>'clase') clave
        FROM b GROUP BY 1, 2, 3 HAVING count(*) > 1
    )
    SELECT coalesce(json_agg(json_build_object(
             'clave', g.clave, 'nombre', g.base, 'laboratorio_id', g.laboratorio_id, 'laboratorio', l.nombre,
             'unidad_base', CASE WHEN g.clase LIKE 'otro:%' THEN 'otro' ELSE g.clase END,
             'unidad_rotulo', CASE WHEN g.clase LIKE 'otro:%' THEN lower(substr(g.clase, 6)) ELSE g.clase END,
             'mezcla_antibiotico', (SELECT count(DISTINCT coalesce(b2.es_antibiotico, false)) > 1 FROM b b2
                                      WHERE b2.laboratorio_id = g.laboratorio_id AND b2.nb->>'base' = g.base AND b2.nb->>'clase' = g.clase),
             'productos', (SELECT json_agg(json_build_object(
                  'product_id', b2.id, 'nombre', b2.nombre, 'numero', (b2.nb->>'numero')::numeric,
                  'unidades_base_sugerido', CASE WHEN EXISTS (SELECT 1 FROM public.product_precios pp
                                                                WHERE pp.product_id = b2.id AND pp.activo AND pp.factor > 1
                                                                  AND pp.factor = (b2.nb->>'numero')::numeric)
                                                 THEN 1 ELSE (b2.nb->>'numero')::numeric END,
                  'precio', (SELECT pp.vineta FROM public.product_precios pp
                              WHERE pp.product_id = b2.id AND pp.activo AND pp.factor = 1 ORDER BY pp.id_presentacion LIMIT 1),
                  'regulado', b2.regulado, 'antibiotico', coalesce(b2.es_antibiotico, false))
                  ORDER BY (b2.nb->>'numero')::numeric)
                  FROM b b2 WHERE b2.laboratorio_id = g.laboratorio_id AND b2.nb->>'base' = g.base AND b2.nb->>'clase' = g.clase))
           ORDER BY g.base), '[]'::json)
      FROM g
      LEFT JOIN public.laboratorios l ON l.id = g.laboratorio_id
     WHERE NOT EXISTS (SELECT 1 FROM public.familia_propuesta_descartada d WHERE d.clave = g.clave));
END $function$;

-- Lo que verifican confirmar y agregar, en un sitio: ningún producto ya en
-- otra familia, que existan, y que no mezclen antibiótico con no antibiótico.
CREATE OR REPLACE FUNCTION public.familia_validar_productos(p_productos jsonb, p_familia bigint DEFAULT NULL)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_out text[] := '{}';
  r record;
  v_ids int[];
BEGIN
  IF p_productos IS NULL OR jsonb_typeof(p_productos) <> 'array' OR jsonb_array_length(p_productos) = 0 THEN
    RETURN ARRAY['Faltan los productos.'];
  END IF;
  FOR r IN SELECT x->>'product_id' pid, x->>'unidades_base' ub FROM jsonb_array_elements(p_productos) x LOOP
    IF r.pid !~ '^\d+$' THEN v_out := v_out || 'Un producto no tiene número.'; CONTINUE; END IF;
    IF r.ub IS NULL OR r.ub !~ '^\d+(\.\d+)?$' OR r.ub::numeric <= 0 OR r.ub::numeric > 100000 THEN
      v_out := v_out || format('Falta cuántas unidades base trae el producto %s.', r.pid);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = r.pid::int) THEN
      v_out := v_out || format('El producto %s no existe.', r.pid);
    END IF;
    IF EXISTS (SELECT 1 FROM public.producto_familia pf WHERE pf.product_id = r.pid::int AND pf.familia_id IS DISTINCT FROM p_familia) THEN
      v_out := v_out || format('El producto %s ya está en otra familia.', r.pid);
    END IF;
  END LOOP;
  SELECT array_agg(DISTINCT (x->>'product_id')::int) INTO v_ids FROM jsonb_array_elements(p_productos) x WHERE x->>'product_id' ~ '^\d+$';
  IF coalesce(array_length(v_ids, 1), 0) <> jsonb_array_length(p_productos) THEN
    v_out := v_out || 'Un producto está dos veces.'::text;
  END IF;
  IF (SELECT count(DISTINCT coalesce(p.es_antibiotico, false)) FROM public.products p
       WHERE p.id = ANY (v_ids) OR p.id IN (SELECT pf.product_id FROM public.producto_familia pf WHERE pf.familia_id = p_familia)) > 1 THEN
    v_out := v_out || 'No se mezcla un antibiótico con lo que no lo es.'::text;
  END IF;
  RETURN v_out;
END $function$;

-- ── Confirmar una familia (Compras) ────────────────────────────────────────
-- p_productos: [{product_id, unidades_base}]. Devuelve {ok, familia_id} o
-- {ok:false, problemas[]}. Nunca une nada sin esta llamada.
CREATE OR REPLACE FUNCTION public.familia_confirmar(p_nombre text, p_unidad_base text, p_productos jsonb,
                                                    p_laboratorio_id integer DEFAULT NULL, p_clave text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_prob text[];
  v_id bigint;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos_editar_datos', 'can_edit')) OR v_yo IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  -- Dos personas confirmando la misma propuesta a la vez: una espera.
  PERFORM pg_advisory_xact_lock(hashtextextended('familia_confirmar', 0));
  v_prob := public.familia_validar_productos(p_productos, NULL);
  IF length(btrim(coalesce(p_nombre, ''))) NOT BETWEEN 3 AND 120 THEN v_prob := v_prob || 'El nombre tiene que tener entre 3 y 120 letras.'::text; END IF;
  IF p_unidad_base IS NULL OR p_unidad_base NOT IN ('tableta', 'capsula', 'ml', 'g', 'sobre', 'ampolla', 'unidad', 'otro') THEN
    v_prob := v_prob || 'Elige la unidad base.'::text;
  END IF;
  IF jsonb_array_length(coalesce(p_productos, '[]')) < 2 THEN v_prob := v_prob || 'Una familia lleva al menos dos productos.'::text; END IF;
  IF coalesce(array_length(v_prob, 1), 0) > 0 THEN
    RETURN json_build_object('ok', false, 'problemas', to_json(v_prob));
  END IF;

  INSERT INTO public.familias (nombre, laboratorio_id, unidad_base, confirmada_por)
  VALUES (btrim(upper(p_nombre)), p_laboratorio_id, p_unidad_base, v_yo) RETURNING id INTO v_id;
  INSERT INTO public.producto_familia (product_id, familia_id, unidades_base, origen, confirmado_por)
  SELECT (x->>'product_id')::int, v_id, (x->>'unidades_base')::numeric,
         CASE WHEN p_clave IS NULL THEN 'a_mano' ELSE 'propuesta' END, v_yo
    FROM jsonb_array_elements(p_productos) x;
  INSERT INTO public.familia_historial (familia_id, accion, despues, por)
  VALUES (v_id, 'confirmar', jsonb_build_object('nombre', btrim(upper(p_nombre)), 'unidad_base', p_unidad_base,
                                                'productos', p_productos, 'clave', p_clave), v_yo);
  RETURN json_build_object('ok', true, 'familia_id', v_id);
END $function$;

-- Descartar una propuesta: no vuelve a salir.
CREATE OR REPLACE FUNCTION public.familia_descartar_propuesta(p_clave text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_yo uuid := public.auth_employee_id();
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos_editar_datos', 'can_edit')) OR v_yo IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF nullif(btrim(p_clave), '') IS NULL THEN RETURN json_build_object('ok', false, 'problemas', json_build_array('Falta la propuesta.')); END IF;
  INSERT INTO public.familia_propuesta_descartada (clave, por) VALUES (p_clave, v_yo) ON CONFLICT DO NOTHING;
  RETURN json_build_object('ok', true);
END $function$;

-- Agregar un producto a una familia que ya existe.
CREATE OR REPLACE FUNCTION public.familia_agregar(p_familia bigint, p_product_id integer, p_unidades_base numeric,
                                                  p_origen text DEFAULT 'a_mano')
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_prob text[];
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos_editar_datos', 'can_edit')) OR v_yo IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.familias f WHERE f.id = p_familia) THEN
    RETURN json_build_object('ok', false, 'problemas', json_build_array('Esa familia no existe.'));
  END IF;
  IF p_origen NOT IN ('a_mano', 'es_nuevo') THEN p_origen := 'a_mano'; END IF;
  v_prob := public.familia_validar_productos(jsonb_build_array(jsonb_build_object('product_id', p_product_id, 'unidades_base', p_unidades_base)), p_familia);
  IF EXISTS (SELECT 1 FROM public.producto_familia WHERE product_id = p_product_id AND familia_id = p_familia) THEN
    v_prob := v_prob || 'Ya está en esta familia.'::text;
  END IF;
  IF coalesce(array_length(v_prob, 1), 0) > 0 THEN RETURN json_build_object('ok', false, 'problemas', to_json(v_prob)); END IF;
  INSERT INTO public.producto_familia (product_id, familia_id, unidades_base, origen, confirmado_por)
  VALUES (p_product_id, p_familia, p_unidades_base, p_origen, v_yo);
  INSERT INTO public.familia_historial (familia_id, product_id, accion, despues, por)
  VALUES (p_familia, p_product_id, 'agregar', jsonb_build_object('unidades_base', p_unidades_base, 'origen', p_origen), v_yo);
  RETURN json_build_object('ok', true);
END $function$;

-- Sacar un producto de su familia. Si quedan menos de dos, la familia se pausa.
CREATE OR REPLACE FUNCTION public.familia_separar(p_product_id integer)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_fila public.producto_familia;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos_editar_datos', 'can_edit')) OR v_yo IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.producto_familia WHERE product_id = p_product_id RETURNING * INTO v_fila;
  IF NOT FOUND THEN RETURN json_build_object('ok', false, 'problemas', json_build_array('Ese producto no está en ninguna familia.')); END IF;
  INSERT INTO public.familia_historial (familia_id, product_id, accion, antes, por)
  VALUES (v_fila.familia_id, p_product_id, 'separar', to_jsonb(v_fila), v_yo);
  IF (SELECT count(*) FROM public.producto_familia WHERE familia_id = v_fila.familia_id) < 2 THEN
    UPDATE public.familias SET estado = 'pausada', updated_at = now() WHERE id = v_fila.familia_id AND estado <> 'pausada';
    IF FOUND THEN
      INSERT INTO public.familia_historial (familia_id, accion, despues, por)
      VALUES (v_fila.familia_id, 'pausar', jsonb_build_object('motivo', 'quedó con menos de dos productos'), v_yo);
    END IF;
  END IF;
  RETURN json_build_object('ok', true);
END $function$;

-- Cambiar cuántas unidades base trae un producto.
CREATE OR REPLACE FUNCTION public.familia_cambiar_unidades(p_product_id integer, p_unidades_base numeric)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_antes numeric;
  v_fam bigint;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos_editar_datos', 'can_edit')) OR v_yo IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_unidades_base IS NULL OR p_unidades_base <= 0 OR p_unidades_base > 100000 THEN
    RETURN json_build_object('ok', false, 'problemas', json_build_array('Las unidades base van de más de 0 a 100,000.'));
  END IF;
  SELECT unidades_base, familia_id INTO v_antes, v_fam FROM public.producto_familia WHERE product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN json_build_object('ok', false, 'problemas', json_build_array('Ese producto no está en ninguna familia.')); END IF;
  IF v_antes = p_unidades_base THEN RETURN json_build_object('ok', true, 'sin_cambio', true); END IF;
  UPDATE public.producto_familia SET unidades_base = p_unidades_base, confirmado_por = v_yo, confirmado_at = now()
   WHERE product_id = p_product_id;
  INSERT INTO public.familia_historial (familia_id, product_id, accion, antes, despues, por)
  VALUES (v_fam, p_product_id, 'unidades', jsonb_build_object('unidades_base', v_antes), jsonb_build_object('unidades_base', p_unidades_base), v_yo);
  RETURN json_build_object('ok', true);
END $function$;

-- Pausar o reanudar una familia (una pausada no cuenta en la etapa B).
CREATE OR REPLACE FUNCTION public.familia_estado(p_familia bigint, p_estado text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_yo uuid := public.auth_employee_id(); v_antes text;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos_editar_datos', 'can_edit')) OR v_yo IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_estado NOT IN ('confirmada', 'pausada') THEN RETURN json_build_object('ok', false, 'problemas', json_build_array('Estado no válido.')); END IF;
  SELECT estado INTO v_antes FROM public.familias WHERE id = p_familia FOR UPDATE;
  IF NOT FOUND THEN RETURN json_build_object('ok', false, 'problemas', json_build_array('Esa familia no existe.')); END IF;
  IF p_estado = 'confirmada' AND (SELECT count(*) FROM public.producto_familia WHERE familia_id = p_familia) < 2 THEN
    RETURN json_build_object('ok', false, 'problemas', json_build_array('Una familia lleva al menos dos productos.'));
  END IF;
  IF v_antes = p_estado THEN RETURN json_build_object('ok', true, 'sin_cambio', true); END IF;
  UPDATE public.familias SET estado = p_estado, updated_at = now() WHERE id = p_familia;
  INSERT INTO public.familia_historial (familia_id, accion, antes, despues, por)
  VALUES (p_familia, CASE WHEN p_estado = 'pausada' THEN 'pausar' ELSE 'reanudar' END,
          jsonb_build_object('estado', v_antes), jsonb_build_object('estado', p_estado), v_yo);
  RETURN json_build_object('ok', true);
END $function$;

-- «Es nuevo»: el producto nuevo reemplaza al viejo. Si el viejo está en una
-- familia, el nuevo entra a ella con sus unidades base (obligatorias).
CREATE OR REPLACE FUNCTION public.producto_reemplazo_anotar(p_nuevo integer, p_viejo integer, p_unidades_base numeric DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_fam bigint;
  r json;
BEGIN
  IF NOT (SELECT public.auth_can_edit_any(ARRAY['productos_editar_datos', 'cargar_compra'])) OR v_yo IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_nuevo IS NULL OR p_viejo IS NULL OR p_nuevo = p_viejo
     OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_nuevo) OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_viejo) THEN
    RETURN json_build_object('ok', false, 'problemas', json_build_array('Elige el producto que reemplaza.'));
  END IF;
  SELECT familia_id INTO v_fam FROM public.producto_familia WHERE product_id = p_viejo;
  IF v_fam IS NOT NULL AND (p_unidades_base IS NULL OR p_unidades_base <= 0) THEN
    RETURN json_build_object('ok', false, 'problemas', json_build_array('Falta cuántas unidades base trae el nuevo.'));
  END IF;
  INSERT INTO public.producto_reemplazo (nuevo_id, viejo_id, confirmado_por) VALUES (p_nuevo, p_viejo, v_yo)
  ON CONFLICT (nuevo_id, viejo_id) DO NOTHING;
  INSERT INTO public.familia_historial (familia_id, product_id, accion, despues, por)
  VALUES (v_fam, p_nuevo, 'reemplazo', jsonb_build_object('viejo_id', p_viejo), v_yo);
  IF v_fam IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.producto_familia WHERE product_id = p_nuevo) THEN
    -- `familia_agregar` exige productos_editar_datos; desde Compras alcanza
    -- con cargar_compra, así que se agrega aquí con las mismas validaciones.
    IF coalesce(array_length(public.familia_validar_productos(jsonb_build_array(jsonb_build_object('product_id', p_nuevo, 'unidades_base', p_unidades_base)), v_fam), 1), 0) > 0 THEN
      RETURN json_build_object('ok', true, 'familia_id', NULL, 'problemas',
        to_json(public.familia_validar_productos(jsonb_build_array(jsonb_build_object('product_id', p_nuevo, 'unidades_base', p_unidades_base)), v_fam)));
    END IF;
    INSERT INTO public.producto_familia (product_id, familia_id, unidades_base, origen, confirmado_por)
    VALUES (p_nuevo, v_fam, p_unidades_base, 'es_nuevo', v_yo);
    INSERT INTO public.familia_historial (familia_id, product_id, accion, despues, por)
    VALUES (v_fam, p_nuevo, 'agregar', jsonb_build_object('unidades_base', p_unidades_base, 'origen', 'es_nuevo'), v_yo);
  END IF;
  RETURN json_build_object('ok', true, 'familia_id', v_fam);
END $function$;

-- ── La ficha: familia, hermanos y precio por unidad base ───────────────────
CREATE OR REPLACE FUNCTION public.familia_de_producto(p_product_id integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_fam bigint;
  v_tol numeric := (SELECT precio_tolerancia FROM public.familias_config WHERE id = 1);
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT familia_id INTO v_fam FROM public.producto_familia WHERE product_id = p_product_id;
  IF v_fam IS NULL THEN
    RETURN json_build_object('familia', NULL,
      'reemplaza', (SELECT json_agg(viejo_id) FROM public.producto_reemplazo WHERE nuevo_id = p_product_id),
      'reemplazado_por', (SELECT json_agg(nuevo_id) FROM public.producto_reemplazo WHERE viejo_id = p_product_id));
  END IF;
  RETURN (
    WITH h AS (
      SELECT pf.product_id, p.nombre, pf.unidades_base, p.activo,
             (SELECT pp.vineta FROM public.product_precios pp
               WHERE pp.product_id = pf.product_id AND pp.activo AND pp.factor = 1 ORDER BY pp.id_presentacion LIMIT 1) precio
        FROM public.producto_familia pf JOIN public.products p ON p.id = pf.product_id
       WHERE pf.familia_id = v_fam
    ), u AS (SELECT h.*, round(h.precio / h.unidades_base, 4) por_unidad FROM h),
    med AS (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY por_unidad) m FROM u WHERE por_unidad > 0)
    SELECT json_build_object(
      'familia', (SELECT json_build_object('id', f.id, 'nombre', f.nombre, 'unidad_base', f.unidad_base, 'estado', f.estado,
                                           'confirmada_at', f.confirmada_at, 'confirmada_por_nombre', e.nombre_corto)
                    FROM public.familias f LEFT JOIN public.employees e ON e.id = f.confirmada_por WHERE f.id = v_fam),
      'precio_tolerancia', v_tol,
      'mediana_por_unidad', (SELECT round(m::numeric, 4) FROM med),
      'productos', (SELECT json_agg(json_build_object(
          'product_id', u.product_id, 'nombre', u.nombre, 'activo', u.activo, 'unidades_base', u.unidades_base,
          'precio', u.precio, 'precio_por_unidad_base', u.por_unidad, 'es_este', u.product_id = p_product_id,
          'fuera_de_linea', CASE WHEN (SELECT m FROM med) > 0 AND u.por_unidad > 0
                                 THEN abs(u.por_unidad - (SELECT m FROM med)) / (SELECT m FROM med) > v_tol END)
          ORDER BY u.unidades_base) FROM u),
      'reemplaza', (SELECT json_agg(viejo_id) FROM public.producto_reemplazo WHERE nuevo_id = p_product_id),
      'reemplazado_por', (SELECT json_agg(nuevo_id) FROM public.producto_reemplazo WHERE viejo_id = p_product_id)));
END $function$;

-- Las familias confirmadas, para la pestaña de Compras.
CREATE OR REPLACE FUNCTION public.familias_lista()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object(
            'id', f.id, 'nombre', f.nombre, 'unidad_base', f.unidad_base, 'estado', f.estado,
            'laboratorio', l.nombre, 'confirmada_at', f.confirmada_at, 'confirmada_por_nombre', e.nombre_corto,
            'productos', (SELECT json_agg(json_build_object('product_id', pf.product_id, 'nombre', p.nombre,
                                                            'unidades_base', pf.unidades_base, 'activo', p.activo)
                                          ORDER BY pf.unidades_base)
                            FROM public.producto_familia pf JOIN public.products p ON p.id = pf.product_id
                           WHERE pf.familia_id = f.id))
           ORDER BY f.nombre), '[]'::json)
            FROM public.familias f
            LEFT JOIN public.laboratorios l ON l.id = f.laboratorio_id
            LEFT JOIN public.employees e ON e.id = f.confirmada_por);
END $function$;

-- Empaques de una familia confirmada SIN existencia en toda la red (bodega,
-- sucursales y vencidos). Sólo la lista: nada se desactiva solo.
CREATE OR REPLACE FUNCTION public.familia_para_desactivar()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object(
            'product_id', p.id, 'nombre', p.nombre, 'familia_id', f.id, 'familia', f.nombre,
            'reemplazado_por', (SELECT json_agg(r.nuevo_id) FROM public.producto_reemplazo r WHERE r.viejo_id = p.id),
            'ultima_venta', (SELECT max(pls.last_sale_date) FROM public.product_last_sale pls WHERE pls.erp_product_id = p.id))
           ORDER BY f.nombre, p.nombre), '[]'::json)
            FROM public.producto_familia pf
            JOIN public.familias f ON f.id = pf.familia_id AND f.estado = 'confirmada'
            JOIN public.products p ON p.id = pf.product_id AND p.activo
           WHERE NOT EXISTS (SELECT 1 FROM public.inventory i WHERE i.erp_product_id = p.id AND i.cantidad > 0));
END $function$;

-- ── Permisos de las funciones ──────────────────────────────────────────────
REVOKE EXECUTE ON FUNCTION public.familia_nombre_base(text), public.familia_validar_productos(jsonb, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.familia_nombre_base(text), public.familia_validar_productos(jsonb, bigint) TO service_role;
REVOKE EXECUTE ON FUNCTION public.familia_propuestas(), public.familia_confirmar(text, text, jsonb, integer, text),
  public.familia_descartar_propuesta(text), public.familia_agregar(bigint, integer, numeric, text),
  public.familia_separar(integer), public.familia_cambiar_unidades(integer, numeric), public.familia_estado(bigint, text),
  public.producto_reemplazo_anotar(integer, integer, numeric), public.familia_de_producto(integer),
  public.familias_lista(), public.familia_para_desactivar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.familia_propuestas(), public.familia_confirmar(text, text, jsonb, integer, text),
  public.familia_descartar_propuesta(text), public.familia_agregar(bigint, integer, numeric, text),
  public.familia_separar(integer), public.familia_cambiar_unidades(integer, numeric), public.familia_estado(bigint, text),
  public.producto_reemplazo_anotar(integer, integer, numeric), public.familia_de_producto(integer),
  public.familias_lista(), public.familia_para_desactivar() TO authenticated, service_role;
