-- Consultas de existencia de VARIOS productos en una sola solicitud (2026-11-30).
--
-- Pedido del usuario: «el sábado terminamos un inventario de bodega … necesito
-- que solicites a las demás sucursales conteo de esos productos … La solicitud
-- de conteo debe ser una sola, no producto por producto», y que de una vez se
-- vea si es un cruce, un producto que no se envió, un error de Bodega, y si ya
-- se aplicó un ajuste.
--
-- No se reescribe el conteo: cada producto sigue siendo una consulta normal
-- (conteo a ciegas, un reconteo, comparar, ajustar, resolver). Lo nuevo es el
-- GRUPO que las junta:
--   · un solo aviso por sucursal («Contar existencia de N productos»), no N;
--   · un solo resumen cuando todo el grupo terminó, no uno por producto;
--   · el informe del grupo, que cruza la diferencia de Bodega (si nació de un
--     conteo) con lo que contó cada sucursal y con los ajustes aplicados.
-- Nada toca una tabla caliente.
SET lock_timeout = '5s';

CREATE TABLE public.consultas_existencia_grupos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  pedido_por   uuid REFERENCES public.employees(id),
  pedido_desde bigint REFERENCES public.branches(id),
  motivo       text,
  urgente      boolean NOT NULL DEFAULT false,
  -- El conteo de donde salieron los productos (p. ej. el de Bodega).
  conteo_id    uuid REFERENCES public.conteos_inventario(id),
  -- La diferencia del conteo de origen, en UNIDADES, por producto:
  -- {"<erp_product_id>": -3}. Se congela al pedir: el informe compara contra
  -- lo que el conteo dijo, no contra lo que la existencia diga después.
  referencia   jsonb NOT NULL DEFAULT '{}'::jsonb,
  cerrado_at   timestamptz
);
CREATE INDEX consultas_existencia_grupos_conteo_idx ON public.consultas_existencia_grupos (conteo_id);

ALTER TABLE public.consultas_existencia
  ADD COLUMN IF NOT EXISTS grupo_id uuid REFERENCES public.consultas_existencia_grupos(id);
CREATE INDEX IF NOT EXISTS consultas_existencia_grupo_idx
  ON public.consultas_existencia (grupo_id) WHERE grupo_id IS NOT NULL;

ALTER TABLE public.consultas_existencia_grupos ENABLE ROW LEVEL SECURITY;
-- Sólo lectura por la tabla, igual que las consultas; se escribe por funciones.
CREATE POLICY consultas_existencia_grupos_select ON public.consultas_existencia_grupos
  FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('conteo_inventario', 'can_view')));
REVOKE ALL ON public.consultas_existencia_grupos FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.consultas_existencia_grupos FROM authenticated;

-- ── La diferencia por producto de un conteo, en unidades ─────────────────────
-- La misma regla que `conteo_cifras_por_producto` para decidir QUÉ producto
-- tiene diferencia (neto en unidades distinto de cero, por producto y área), y
-- la diferencia en unidades (`diferencia × mult`) para compararla con lo que
-- cuentan las sucursales, que la base mide en unidades.
CREATE OR REPLACE FUNCTION public.conteo_diferencia_por_producto(p_conteo uuid)
 RETURNS TABLE(erp_product_id integer, unidades integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH neto AS MATERIALIZED (SELECT * FROM public.conteo_lineas_netas(p_conteo)),
  it AS MATERIALIZED (
    SELECT ci.erp_product_id, ci.is_vencidos, ci.diferencia, nt.factor, nt.mult,
           bool_or(coalesce(nt.grupo_mixto, false))
             OVER (PARTITION BY ci.erp_product_id, ci.is_vencidos) AS prod_mixto
      FROM public.conteo_inventario_items ci
      LEFT JOIN neto nt ON nt.item_id = ci.id
     WHERE ci.conteo_id = p_conteo
  ),
  por_area AS (
    SELECT it.erp_product_id, it.is_vencidos,
           coalesce(sum(it.diferencia * CASE WHEN it.prod_mixto THEN coalesce(it.factor, 1) ELSE 1 END), 0) AS neto_u,
           coalesce(sum(coalesce(it.diferencia, 0) * coalesce(it.mult, 1)), 0) AS unidades
      FROM it GROUP BY 1, 2
  )
  SELECT p.erp_product_id, sum(p.unidades)::int
    FROM por_area p
   GROUP BY p.erp_product_id
  HAVING bool_or(p.neto_u <> 0);
$function$;
REVOKE EXECUTE ON FUNCTION public.conteo_diferencia_por_producto(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_diferencia_por_producto(uuid) TO service_role;

-- ── Pedir el grupo ───────────────────────────────────────────────────────────
-- `p_productos` NULL con `p_conteo`: los productos con diferencia de ese conteo,
-- elegidos por la base (no por el navegador).
CREATE OR REPLACE FUNCTION public.consulta_existencia_crear_grupo(
  p_salas integer[], p_productos integer[] DEFAULT NULL, p_motivo text DEFAULT NULL,
  p_urgente boolean DEFAULT false, p_conteo uuid DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_grupo uuid;
  v_id uuid;
  v_prod int;
  v_productos int[];
  v_creadas int := 0;
  v_omitidos int[] := '{}';
  v_ref jsonb := '{}'::jsonb;
  v_motivo text := nullif(trim(p_motivo), '');
  v_n int;
  r record;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('conteo_inventario', 'can_edit')) THEN
    RAISE EXCEPTION 'SIN_PERMISO';
  END IF;
  IF p_salas IS NULL OR cardinality(p_salas) = 0 THEN RAISE EXCEPTION 'SIN_SALAS'; END IF;

  IF p_conteo IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.conteos_inventario WHERE id = p_conteo) THEN
      RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO';
    END IF;
    SELECT coalesce(jsonb_object_agg(d.erp_product_id::text, d.unidades), '{}'::jsonb)
      INTO v_ref
      FROM public.conteo_diferencia_por_producto(p_conteo) d
     WHERE p_productos IS NULL OR d.erp_product_id = ANY (p_productos);
  END IF;

  v_productos := CASE WHEN p_productos IS NOT NULL
                      THEN (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(p_productos) x)
                      ELSE (SELECT array_agg(k::int ORDER BY k::int) FROM jsonb_object_keys(v_ref) k) END;
  IF v_productos IS NULL OR cardinality(v_productos) = 0 THEN RAISE EXCEPTION 'SIN_PRODUCTOS'; END IF;
  IF cardinality(v_productos) > 300 THEN RAISE EXCEPTION 'DEMASIADOS_PRODUCTOS'; END IF;

  INSERT INTO public.consultas_existencia_grupos (pedido_por, pedido_desde, motivo, urgente, conteo_id, referencia)
  VALUES (public.auth_employee_id(), public.auth_employee_branch_id(), v_motivo,
          coalesce(p_urgente, false), p_conteo, v_ref)
  RETURNING id INTO v_grupo;

  FOREACH v_prod IN ARRAY v_productos LOOP
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_prod) THEN
      v_omitidos := v_omitidos || v_prod; CONTINUE;
    END IF;
    INSERT INTO public.consultas_existencia (pedido_por, pedido_desde, erp_product_id, motivo, origen, grupo_id)
    VALUES (public.auth_employee_id(), public.auth_employee_branch_id(), v_prod, v_motivo, 'manual', v_grupo)
    RETURNING id INTO v_id;

    -- Las mismas salas que `consulta_existencia_crear`: no se pide dos veces lo
    -- que una sucursal ya tiene pendiente de ese producto.
    INSERT INTO public.consultas_existencia_salas (consulta_id, erp_sucursal_id, branch_id)
    SELECT v_id, m.erp_sucursal_id, m.branch_id
      FROM public.erp_sucursal_map m
     WHERE m.erp_sucursal_id = ANY (p_salas)
       AND NOT EXISTS (
         SELECT 1 FROM public.consultas_existencia_salas s
           JOIN public.consultas_existencia c ON c.id = s.consulta_id
          WHERE c.erp_product_id = v_prod AND s.erp_sucursal_id = m.erp_sucursal_id
            AND s.estado IN ('PENDIENTE', 'RECONTAR'));
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN
      DELETE FROM public.consultas_existencia WHERE id = v_id;
      v_omitidos := v_omitidos || v_prod;
    ELSE
      v_creadas := v_creadas + 1;
    END IF;
  END LOOP;
  IF v_creadas = 0 THEN RAISE EXCEPTION 'YA_PEDIDA'; END IF;

  -- UN aviso por sucursal, con cuántos productos le tocan.
  FOR r IN
    SELECT s.branch_id, count(*)::int AS n
      FROM public.consultas_existencia_salas s
      JOIN public.consultas_existencia c ON c.id = s.consulta_id
     WHERE c.grupo_id = v_grupo
     GROUP BY s.branch_id
  LOOP
    PERFORM public.notify_employees(
      public.consulta_existencia_contadores(r.branch_id), 'SYSTEM',
      CASE WHEN p_urgente THEN 'URGENTE · ' ELSE '' END
        || 'Contar existencia de ' || r.n || CASE WHEN r.n = 1 THEN ' producto' ELSE ' productos' END,
      coalesce(v_motivo || '. ', '')
        || 'Cuenta lo que hay en el estante de cada producto, por presentación, y escríbelo en el portal en Conteo de inventario → Consultas.',
      '/conteo-inventario?tab=consultas',
      jsonb_build_object('consulta_existencia_grupo', v_grupo, 'productos', r.n, 'urgente', coalesce(p_urgente, false)),
      true, r.branch_id::int);
  END LOOP;

  RETURN json_build_object('grupo', v_grupo, 'productos', v_creadas, 'omitidos', to_json(v_omitidos));
END $function$;
REVOKE EXECUTE ON FUNCTION public.consulta_existencia_crear_grupo(integer[], integer[], text, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consulta_existencia_crear_grupo(integer[], integer[], text, boolean, uuid) TO authenticated, service_role;

-- ── El informe del grupo ─────────────────────────────────────────────────────
-- Por producto: la diferencia de Bodega (si nació de un conteo), lo que contó
-- cada sucursal, qué parece haber pasado y los ajustes de inventario de ese
-- producto desde que empezó el conteo de origen. Mientras una sucursal no
-- termina, no se muestra su diferencia (es la regla de `consultas_existencia_lista`).
CREATE OR REPLACE FUNCTION public.consulta_existencia_grupo_informe(p_grupo uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  g public.consultas_existencia_grupos%ROWTYPE;
  v_desde timestamptz;
  v json;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('conteo_inventario', 'can_view')) THEN
    RAISE EXCEPTION 'SIN_PERMISO';
  END IF;
  SELECT * INTO g FROM public.consultas_existencia_grupos WHERE id = p_grupo;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_ENCONTRADA'; END IF;
  v_desde := coalesce((SELECT created_at FROM public.conteos_inventario WHERE id = g.conteo_id), g.created_at);

  WITH sal AS (
    SELECT c.erp_product_id, b.name AS sala, s.estado,
           CASE WHEN s.estado IN ('PENDIENTE', 'RECONTAR') THEN NULL ELSE coalesce(s.diferencia, 0) END AS dif
      FROM public.consultas_existencia c
      JOIN public.consultas_existencia_salas s ON s.consulta_id = c.id
      JOIN public.branches b ON b.id = s.branch_id
     WHERE c.grupo_id = p_grupo
  ),
  prod AS (
    SELECT c.erp_product_id, p.nombre,
           (g.referencia ->> c.erp_product_id::text)::int AS bodega,
           bool_or(sa.estado IN ('PENDIENTE', 'RECONTAR')) AS pendiente,
           coalesce(sum(sa.dif) FILTER (WHERE sa.dif > 0), 0)::int AS sobran,
           coalesce(sum(sa.dif) FILTER (WHERE sa.dif < 0), 0)::int AS faltan,
           string_agg(sa.sala, ', ' ORDER BY sa.sala) FILTER (WHERE sa.dif > 0) AS salas_sobran,
           string_agg(sa.sala, ', ' ORDER BY sa.sala) FILTER (WHERE sa.dif < 0) AS salas_faltan,
           json_agg(json_build_object('sala', sa.sala, 'estado', sa.estado, 'diferencia', sa.dif,
                    'texto', CASE WHEN sa.dif IS NULL OR sa.dif = 0 THEN NULL
                                  ELSE public.unidades_en_presentaciones(c.erp_product_id, sa.dif) END)
                    ORDER BY sa.sala) AS salas
      FROM public.consultas_existencia c
      JOIN public.products p ON p.id = c.erp_product_id
      LEFT JOIN sal sa ON sa.erp_product_id = c.erp_product_id
     WHERE c.grupo_id = p_grupo
     GROUP BY c.erp_product_id, p.nombre
  ),
  ajustes AS (
    SELECT (i ->> 'erp_product_id')::int AS erp_product_id,
           json_agg(json_build_object(
             'tipo', CASE ar.type WHEN 'INVENTORY_LOAD_REQUEST' THEN 'Carga' ELSE 'Descarte' END,
             'sucursal', ar.metadata ->> 'branch_name',
             'fecha', ar.created_at,
             'estado', ar.status,
             'aplicado', ar.metadata ? 'erp_aplicado',
             'cantidad', (i ->> 'cantidad')::numeric,
             'presentacion', i ->> 'presentacion_tipo')
             ORDER BY ar.created_at) AS lista
      FROM public.approval_requests ar
      CROSS JOIN LATERAL jsonb_array_elements(coalesce(ar.metadata -> 'items', '[]'::jsonb)) i
     WHERE ar.type IN ('INVENTORY_LOAD_REQUEST', 'INVENTORY_DISCARD_REQUEST')
       AND ar.created_at >= v_desde
       AND (i ->> 'erp_product_id') ~ '^\d+$'
       AND (i ->> 'erp_product_id')::int IN (SELECT erp_product_id FROM prod)
     GROUP BY 1
  )
  SELECT json_build_object(
    'grupo', json_build_object('id', g.id, 'created_at', g.created_at, 'motivo', g.motivo,
                               'urgente', g.urgente, 'conteo_id', g.conteo_id, 'cerrado_at', g.cerrado_at),
    'productos', coalesce(json_agg(json_build_object(
      'erp_product_id', pr.erp_product_id, 'nombre', pr.nombre,
      'bodega', pr.bodega,
      'bodega_texto', CASE WHEN coalesce(pr.bodega, 0) = 0 THEN NULL
                           ELSE public.unidades_en_presentaciones(pr.erp_product_id, pr.bodega) END,
      'veredicto', CASE
        WHEN pr.pendiente THEN 'pendiente'
        WHEN coalesce(pr.bodega, 0) < 0 AND pr.sobran > 0 THEN 'cruce'
        WHEN coalesce(pr.bodega, 0) > 0 AND pr.faltan < 0 THEN 'no_salio'
        WHEN coalesce(pr.bodega, 0) <> 0 AND pr.sobran = 0 AND pr.faltan = 0 THEN 'bodega'
        WHEN pr.bodega IS NULL AND pr.sobran = 0 AND pr.faltan = 0 THEN 'cuadra'
        ELSE 'revisar' END,
      -- ¿La diferencia de las sucursales explica TODA la de Bodega?
      'coincide', coalesce(pr.bodega, 0) <> 0
                  AND (pr.bodega + pr.sobran + pr.faltan) = 0,
      'salas_sobran', pr.salas_sobran, 'salas_faltan', pr.salas_faltan,
      'salas', pr.salas,
      'ajustes', coalesce(aj.lista, '[]'::json))
      ORDER BY pr.pendiente, pr.nombre), '[]'::json)
  ) INTO v
  FROM prod pr LEFT JOIN ajustes aj ON aj.erp_product_id = pr.erp_product_id;
  RETURN v;
END $function$;
REVOKE EXECUTE ON FUNCTION public.consulta_existencia_grupo_informe(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consulta_existencia_grupo_informe(uuid) TO authenticated, service_role;

-- ── La lista de grupos ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.consultas_existencia_grupos_lista()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v json;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('conteo_inventario', 'can_view')) THEN
    RAISE EXCEPTION 'SIN_PERMISO';
  END IF;
  SELECT coalesce(json_agg(to_json(t) ORDER BY t.created_at DESC), '[]'::json) INTO v FROM (
    SELECT g.id, g.created_at, g.motivo, g.urgente, g.conteo_id, g.cerrado_at, g.pedido_por,
           (SELECT count(*) FROM public.consultas_existencia c WHERE c.grupo_id = g.id)::int AS productos,
           count(s.id)::int AS conteos,
           count(s.id) FILTER (WHERE s.estado NOT IN ('PENDIENTE', 'RECONTAR'))::int AS contados,
           count(s.id) FILTER (WHERE s.estado = 'DESCUADRE')::int AS descuadres
      FROM public.consultas_existencia_grupos g
      LEFT JOIN public.consultas_existencia c ON c.grupo_id = g.id
      LEFT JOIN public.consultas_existencia_salas s ON s.consulta_id = c.id
     WHERE g.created_at > now() - interval '60 days'
     GROUP BY g.id
  ) t;
  RETURN v;
END $function$;
REVOKE EXECUTE ON FUNCTION public.consultas_existencia_grupos_lista() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consultas_existencia_grupos_lista() TO authenticated, service_role;

-- ── El resumen del grupo, una sola vez ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public.consulta_existencia_avisar_resumen_grupo(p_grupo uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  g public.consultas_existencia_grupos%ROWTYPE;
  v_total int; v_cuadran int;
  v_dest uuid[];
BEGIN
  SELECT * INTO g FROM public.consultas_existencia_grupos WHERE id = p_grupo;
  SELECT count(*), count(*) FILTER (WHERE NOT x.con_dif)
    INTO v_total, v_cuadran
    FROM (SELECT c.id, bool_or(coalesce(s.diferencia, 0) <> 0) AS con_dif
            FROM public.consultas_existencia c
            JOIN public.consultas_existencia_salas s ON s.consulta_id = c.id
           WHERE c.grupo_id = p_grupo GROUP BY c.id) x;

  SELECT coalesce(array_agg(DISTINCT e.id), '{}') INTO v_dest
    FROM public.employees e
   WHERE e.status = 'ACTIVO' AND e.id = ANY (public.destinatarios_de_productos());
  IF g.pedido_por IS NOT NULL THEN v_dest := v_dest || g.pedido_por; END IF;

  PERFORM public.notify_employees(
    v_dest, 'SYSTEM',
    'Conteo de ' || v_total || ' productos terminado',
    v_cuadran || ' cuadran en todas las sucursales y ' || (v_total - v_cuadran)
      || ' tienen diferencia. Mira el informe en Conteo de inventario → Consultas.',
    '/conteo-inventario?tab=consultas',
    jsonb_build_object('consulta_existencia_grupo', p_grupo),
    true, NULL);
END $function$;
REVOKE EXECUTE ON FUNCTION public.consulta_existencia_avisar_resumen_grupo(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consulta_existencia_avisar_resumen_grupo(uuid) TO service_role;

-- ── Contar: un producto de un grupo no avisa solo ───────────────────────────
-- La definición viva, con un solo cambio al cerrar: si la consulta es de un
-- grupo, el resumen sale cuando termina el GRUPO entero, y una sola vez.
CREATE OR REPLACE FUNCTION public.consulta_existencia_contar(p_id uuid, p_conteo jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  s public.consultas_existencia_salas%ROWTYPE;
  v_producto int;
  v_regulado boolean;
  v_perecedero boolean;
  v_cmp jsonb;
  v_estado text;
  v_yo uuid := public.auth_employee_id();
  v_grupo uuid;
BEGIN
  IF NOT public.auth_has_module_permission('conteo_inventario', 'can_edit') THEN
    RAISE EXCEPTION 'SIN_PERMISO';
  END IF;
  SELECT * INTO s FROM public.consultas_existencia_salas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_ENCONTRADA'; END IF;
  IF public.auth_module_scope('conteo_inventario') <> 'ALL' AND s.branch_id <> public.auth_employee_branch_id() THEN
    RAISE EXCEPTION 'FUERA_DE_ALCANCE';
  END IF;
  IF s.estado NOT IN ('PENDIENTE', 'RECONTAR') THEN RAISE EXCEPTION 'YA_CONTADA'; END IF;

  SELECT c.erp_product_id, coalesce(p.regulado, false), coalesce(p.perecedero, false)
    INTO v_producto, v_regulado, v_perecedero
    FROM public.consultas_existencia c JOIN public.products p ON p.id = c.erp_product_id
   WHERE c.id = s.consulta_id;

  IF jsonb_typeof(p_conteo) <> 'array' THEN RAISE EXCEPTION 'CONTEO_INVALIDO'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_conteo) x
     WHERE (x->>'cantidad') !~ '^\d+$' OR (x->>'factor') !~ '^[1-9]\d*$'
        OR coalesce(trim(x->>'tipo'), '') = ''
        OR (v_regulado AND (x->>'cantidad')::int > 0 AND coalesce(trim(x->>'lote'), '') = '')
        -- Un perecedero contado sin fecha no se podría cargar si hiciera falta.
        OR (v_perecedero AND (x->>'cantidad')::int > 0
            AND coalesce(x->>'vence', '') !~ '^\d{4}-\d{2}-\d{2}$')) THEN
    RAISE EXCEPTION 'CONTEO_INVALIDO';
  END IF;

  v_cmp := public.consulta_existencia_comparar(v_producto, s.erp_sucursal_id, p_conteo);

  IF s.estado = 'PENDIENTE' THEN
    v_estado := CASE WHEN (v_cmp->>'cuadra')::boolean THEN 'CUADRA' ELSE 'RECONTAR' END;
    UPDATE public.consultas_existencia_salas
       SET conteo_1 = p_conteo, contado_1_por = v_yo, contado_1_at = now(),
           sistema = jsonb_build_object('ronda_1', v_cmp),
           estado = v_estado,
           diferencia = CASE WHEN v_estado = 'CUADRA' THEN 0 END
     WHERE id = p_id;
  ELSE
    v_estado := CASE WHEN (v_cmp->>'cuadra')::boolean THEN 'CUADRA' ELSE 'DESCUADRE' END;
    UPDATE public.consultas_existencia_salas
       SET conteo_2 = p_conteo, contado_2_por = v_yo, contado_2_at = now(),
           sistema = sistema || jsonb_build_object('ronda_2', v_cmp),
           estado = v_estado,
           diferencia = (v_cmp->>'diferencia')::int
     WHERE id = p_id;
  END IF;

  -- Todas contestaron: se cierra y se avisa el resumen, una sola vez.
  IF v_estado <> 'RECONTAR' AND NOT EXISTS (
       SELECT 1 FROM public.consultas_existencia_salas
        WHERE consulta_id = s.consulta_id AND estado IN ('PENDIENTE', 'RECONTAR')) THEN
    UPDATE public.consultas_existencia SET cerrada_at = now()
     WHERE id = s.consulta_id AND cerrada_at IS NULL
    RETURNING grupo_id INTO v_grupo;
    IF FOUND THEN
      IF v_grupo IS NULL THEN
        PERFORM public.consulta_existencia_avisar_resumen(s.consulta_id);
      ELSIF NOT EXISTS (SELECT 1 FROM public.consultas_existencia
                         WHERE grupo_id = v_grupo AND cerrada_at IS NULL) THEN
        UPDATE public.consultas_existencia_grupos SET cerrado_at = now()
         WHERE id = v_grupo AND cerrado_at IS NULL;
        IF FOUND THEN PERFORM public.consulta_existencia_avisar_resumen_grupo(v_grupo); END IF;
      END IF;
    END IF;
  END IF;

  -- En RECONTAR no se dice cuánto ni hacia dónde: sería dictarle el número.
  RETURN CASE WHEN v_estado = 'RECONTAR' THEN json_build_object('estado', v_estado)
         ELSE json_build_object('estado', v_estado, 'contado', v_cmp->'contado', 'sistema', v_cmp->'sistema',
                                'diferencia', v_cmp->'diferencia',
                                'texto', public.unidades_en_presentaciones(v_producto, (v_cmp->>'diferencia')::int)) END;
END $function$;
