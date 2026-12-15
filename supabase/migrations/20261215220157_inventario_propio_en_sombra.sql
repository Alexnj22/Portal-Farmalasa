SET lock_timeout = '5s';

-- Inventario propio por lote, EN SOMBRA (decisión del usuario, 2026-12-15).
--
-- El portal lleva su propio kardex por sucursal × producto × lote: un
-- movimiento por evento, y la existencia sale de sumarlos. Mientras esté en
-- sombra nadie vende contra este número: manda el espejo (`inventory`).
--
--   · inv_movimientos: append-only. Lo escribe SÓLO `inv_alimentar`, que lee lo
--     que el portal ya registra (ventas, compras, traslados por lote, cargas y
--     descargas aplicadas). Por cada evento calcula lo que DEBERÍA haber y
--     escribe la diferencia contra lo ya escrito: reprocesar no duplica, y una
--     venta anulada o un lote reasignado se corrige con un movimiento nuevo,
--     nunca editando el viejo.
--   · inv_saldos: la existencia; la mueve un trigger por SENTENCIA sobre lo que
--     se insertó (sólo las filas afectadas, nunca la tabla entera).
--   · inv_diferencias / inv_cuadre: cada noche, portal contra espejo por lote,
--     con la causa probable. NO pisa nada: queda para revisar.
--
-- No pone triggers ni DDL sobre las tablas calientes: sólo las LEE.
-- El saldo inicial se toma en la primera corrida nocturna (sucursales cerradas).

-- ── Estado ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.inv_estado (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  inicio_at timestamptz,
  ultima_corrida_at timestamptz,
  ultima_completa_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.inv_estado (id) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE public.inv_estado ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inv_estado_select ON public.inv_estado;
CREATE POLICY inv_estado_select ON public.inv_estado FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('inventario', 'can_view')));

-- ── Movimientos ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.inv_movimientos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ocurrido_at timestamptz NOT NULL,
  erp_sucursal_id smallint NOT NULL,
  product_id integer NOT NULL,
  lote_id bigint REFERENCES public.lotes(id),
  vencidos boolean NOT NULL DEFAULT false,
  tipo text NOT NULL CHECK (tipo IN ('inicial', 'venta', 'venta_anulada', 'compra', 'traslado_salida', 'traslado_entrada',
                                     'carga', 'descarga', 'conteo', 'vencido', 'devolucion_cliente', 'devolucion_proveedor', 'correccion')),
  unidades numeric NOT NULL CHECK (unidades <> 0),
  ref_tabla text NOT NULL,
  ref_id text NOT NULL,
  renglon bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_movimientos_ref_idx ON public.inv_movimientos (ref_tabla, ref_id);
CREATE INDEX IF NOT EXISTS inv_movimientos_producto_idx ON public.inv_movimientos (product_id, erp_sucursal_id, ocurrido_at);
CREATE INDEX IF NOT EXISTS inv_movimientos_lote_idx ON public.inv_movimientos (lote_id);
ALTER TABLE public.inv_movimientos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inv_movimientos_select ON public.inv_movimientos;
CREATE POLICY inv_movimientos_select ON public.inv_movimientos FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('inventario', 'can_view')));

-- ── Saldos ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.inv_saldos (
  product_id integer NOT NULL,
  erp_sucursal_id smallint NOT NULL,
  vencidos boolean NOT NULL,
  lote_key bigint NOT NULL,            -- coalesce(lote_id, 0): 0 = vendido sin lote reconocible
  lote_id bigint REFERENCES public.lotes(id),
  existencia numeric NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, erp_sucursal_id, vencidos, lote_key)
);
CREATE INDEX IF NOT EXISTS inv_saldos_lote_idx ON public.inv_saldos (lote_id);
ALTER TABLE public.inv_saldos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inv_saldos_select ON public.inv_saldos;
CREATE POLICY inv_saldos_select ON public.inv_saldos FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('inventario', 'can_view')));

CREATE OR REPLACE FUNCTION public.inv_saldos_mover()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  INSERT INTO public.inv_saldos AS s (product_id, erp_sucursal_id, vencidos, lote_key, lote_id, existencia)
  SELECT n.product_id, n.erp_sucursal_id, n.vencidos, coalesce(n.lote_id, 0), max(n.lote_id), sum(n.unidades)
    FROM nuevos n GROUP BY 1, 2, 3, 4
  ON CONFLICT (product_id, erp_sucursal_id, vencidos, lote_key)
  DO UPDATE SET existencia = s.existencia + EXCLUDED.existencia, updated_at = now();
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public.inv_saldos_mover() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS inv_movimientos_saldos ON public.inv_movimientos;
CREATE TRIGGER inv_movimientos_saldos AFTER INSERT ON public.inv_movimientos
  REFERENCING NEW TABLE AS nuevos FOR EACH STATEMENT EXECUTE FUNCTION public.inv_saldos_mover();

-- ── Comparación con el espejo ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.inv_diferencias (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fecha date NOT NULL,
  erp_sucursal_id smallint NOT NULL,
  product_id integer NOT NULL,
  lote_id bigint REFERENCES public.lotes(id),
  vencidos boolean NOT NULL DEFAULT false,
  portal numeric NOT NULL,
  espejo numeric NOT NULL,
  diferencia numeric NOT NULL,
  diferencia_producto numeric NOT NULL,   -- la del producto en esa sucursal, sumando sus lotes
  causa text NOT NULL CHECK (causa IN ('reparto_entre_lotes', 'generico', 'venta_sin_lote', 'traslado_en_camino', 'sin_explicar')),
  estado text NOT NULL DEFAULT 'abierta' CHECK (estado IN ('abierta', 'explicada', 'ajustada')),
  nota text CHECK (nota IS NULL OR length(nota) <= 500),
  revisada_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  revisada_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_diferencias_clave_idx
  ON public.inv_diferencias (fecha, erp_sucursal_id, product_id, (coalesce(lote_id, 0)), vencidos);
CREATE INDEX IF NOT EXISTS inv_diferencias_lote_idx ON public.inv_diferencias (lote_id);
CREATE INDEX IF NOT EXISTS inv_diferencias_revisada_idx ON public.inv_diferencias (revisada_por);
ALTER TABLE public.inv_diferencias ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inv_diferencias_select ON public.inv_diferencias;
CREATE POLICY inv_diferencias_select ON public.inv_diferencias FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('inventario', 'can_view')));

CREATE TABLE IF NOT EXISTS public.inv_cuadre (
  fecha date NOT NULL,
  erp_sucursal_id smallint NOT NULL,
  productos integer NOT NULL,
  productos_cuadran integer NOT NULL,
  lotes integer NOT NULL,
  lotes_cuadran integer NOT NULL,
  unidades_portal numeric NOT NULL,
  unidades_espejo numeric NOT NULL,
  unidades_desvio numeric NOT NULL,       -- suma de |diferencia| por producto
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fecha, erp_sucursal_id)
);
ALTER TABLE public.inv_cuadre ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inv_cuadre_select ON public.inv_cuadre;
CREATE POLICY inv_cuadre_select ON public.inv_cuadre FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('inventario', 'can_view')));

-- ── El espejo, en UNIDADES ─────────────────────────────────────────────────
-- `inventory` guarda una fila por presentación (79 CAJA + 10 BLISTER X 10), y
-- el factor viene en `detalle` («1x200»), como lo lee `inventory_daily_snapshot`.
-- OJO: `lote_existencias` suma esas cantidades sin el factor (79 + 10 = 89 en
-- vez de 15,900); por eso la comparación NO la usa.
CREATE OR REPLACE FUNCTION public.inv_espejo()
RETURNS TABLE (erp_sucursal_id smallint, product_id integer, lote_id bigint, vencidos boolean, existencia numeric)
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT i.erp_sucursal_id, i.erp_product_id, l.id, coalesce(i.is_vencidos, false),
         sum(i.cantidad * coalesce((regexp_match(i.detalle, '\d+[xX](\d+)'))[1]::numeric, 1))
    FROM public.inventory i
    LEFT JOIN public.lotes l ON l.product_id = i.erp_product_id AND l.lote = public.lote_normal(i.lote)
   WHERE i.cantidad <> 0 AND i.erp_product_id IS NOT NULL
   GROUP BY 1, 2, 3, 4;
$$;
REVOKE EXECUTE ON FUNCTION public.inv_espejo() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inv_espejo() TO service_role;

-- ── El alimentador ─────────────────────────────────────────────────────────
-- p_completo=false (cada 10 min): sólo lo que se movió en las últimas horas.
-- p_completo=true (cada noche): todo desde el inicio, y también lo que la
-- fuente ya no tiene (un traslado reasignado a otro lote, una venta que se
-- fue). La primera corrida completa toma el saldo inicial y termina ahí.
CREATE OR REPLACE FUNCTION public.inv_alimentar(p_completo boolean DEFAULT false)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_ini timestamptz; v_ult timestamptz; v_desde timestamptz; v_n int; v_ahora timestamptz := clock_timestamp();
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('inv_alimentar')) THEN
    RETURN json_build_object('hecho', false, 'motivo', 'otra corrida en curso');
  END IF;
  SELECT inicio_at, ultima_corrida_at INTO v_ini, v_ult FROM inv_estado WHERE id FOR UPDATE;

  IF v_ini IS NULL THEN
    IF NOT p_completo THEN RETURN json_build_object('hecho', false, 'motivo', 'sin saldo inicial todavía'); END IF;
    PERFORM lotes_al_dia();
    INSERT INTO inv_movimientos (ocurrido_at, erp_sucursal_id, product_id, lote_id, vencidos, tipo, unidades, ref_tabla, ref_id, renglon)
    SELECT v_ahora, e.erp_sucursal_id, e.product_id, e.lote_id, e.vencidos, 'inicial', e.existencia, 'inicial', 'inicio', 0
      FROM inv_espejo() e WHERE e.existencia <> 0;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    UPDATE inv_estado SET inicio_at = v_ahora, ultima_corrida_at = v_ahora, ultima_completa_at = v_ahora WHERE id;
    RETURN json_build_object('hecho', true, 'inicial', v_n);
  END IF;

  v_desde := CASE WHEN p_completo THEN v_ini ELSE greatest(v_ini, coalesce(v_ult, v_ini) - interval '2 hours') END;

  CREATE TEMP TABLE IF NOT EXISTS _inv_obj (tipo text, ref_tabla text, ref_id text, renglon bigint, erp_sucursal_id smallint,
                                            product_id int, lote_id bigint, vencidos boolean, unidades numeric, ocurrido_at timestamptz) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _inv_refs (ref_tabla text, ref_id text) ON COMMIT DROP;
  TRUNCATE _inv_obj; TRUNCATE _inv_refs;

  -- Ventas: las facturas que llegaron desde el inicio. Una factura que deja de
  -- contar como venta queda sin objetivo y se devuelve (venta_anulada).
  -- venta-a-mano: no, usa venta_valida.
  INSERT INTO _inv_refs
  SELECT 'venta', s.id::text FROM sales_invoices s
   WHERE s.created_at >= v_ini AND (p_completo OR s.created_at >= v_desde OR s.updated_at >= v_desde);
  INSERT INTO _inv_obj
  SELECT 'venta', 'venta', s.id::text, coalesce(it.linea_num::bigint, it.id), m.erp_sucursal_id::smallint, it.erp_product_id,
         l.id, false, -(it.cantidad * coalesce(it.factor_unidades, 1)), s.created_at
    FROM _inv_refs r
    JOIN sales_invoices s ON r.ref_tabla = 'venta' AND s.id = r.ref_id::bigint
    JOIN sales_invoice_items it ON it.invoice_id = s.id
    JOIN erp_sucursal_map m ON m.branch_id = s.branch_id
    LEFT JOIN lotes l ON l.product_id = it.erp_product_id AND l.lote = lote_normal(it.lote)
   WHERE venta_valida(s.estado) AND it.erp_product_id IS NOT NULL AND it.cantidad <> 0;

  -- Compras cargadas en el portal: entran al lugar de la carga.
  INSERT INTO _inv_obj
  SELECT 'compra', 'compra', e.registro_id::text, e.k, e.lugar, e.product_id, l.id, false, e.unidades, e.cargado_at
    FROM lotes_entradas_de_compras() e
    LEFT JOIN lotes l ON l.product_id = e.product_id AND l.lote = e.lote
   WHERE e.cargado_at >= v_desde AND e.unidades <> 0;
  INSERT INTO _inv_refs SELECT DISTINCT 'compra', ref_id FROM _inv_obj WHERE ref_tabla = 'compra';

  -- Traslados por lote: sale del origen al enviarse; entra al destino cuando
  -- se recibe (pedido: la línea recibida; entre sucursales: el recibido; lo
  -- que la compra repartió directo entra al enviarse).
  CREATE TEMP TABLE IF NOT EXISTS _inv_tr ON COMMIT DROP AS
    SELECT t.*, NULL::timestamptz recibido_at FROM lote_traslados t WITH NO DATA;
  TRUNCATE _inv_tr;
  INSERT INTO _inv_tr
  SELECT t.*, CASE t.fuente
                WHEN 'compra' THEN t.enviado_at
                WHEN 'pedido' THEN (SELECT coalesce(p.recibido_at, p.updated_at) FROM pedido_traslado_linea p
                                     WHERE p.id = t.fuente_id::uuid AND p.estado = 'recibida')
                WHEN 'sucursal' THEN (SELECT coalesce(nullif(a.metadata->'erp_recibido'->>'at', '')::timestamptz, a.updated_at)
                                        FROM approval_requests a WHERE a.id = t.fuente_id::uuid AND a.metadata ? 'erp_recibido')
              END
    FROM lote_traslados t
   WHERE t.enviado_at >= v_ini AND t.unidades <> 0
     AND (t.fuente = 'compra' OR t.fuente_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
     AND (p_completo OR t.updated_at >= v_desde OR t.enviado_at >= v_ahora - interval '10 days');
  INSERT INTO _inv_refs SELECT DISTINCT 'traslado', fuente || ':' || fuente_id FROM _inv_tr;
  INSERT INTO _inv_obj
  SELECT 'traslado_salida', 'traslado', t.fuente || ':' || t.fuente_id, t.renglon, t.desde, t.product_id, t.lote_id, false, -t.unidades, t.enviado_at
    FROM _inv_tr t
  UNION ALL
  SELECT 'traslado_entrada', 'traslado', t.fuente || ':' || t.fuente_id, t.renglon, t.hacia, t.product_id, t.lote_id, false, t.unidades, t.recibido_at
    FROM _inv_tr t WHERE t.recibido_at IS NOT NULL;

  -- Cargas y descargas aprobadas y aplicadas.
  INSERT INTO _inv_obj
  SELECT CASE a.type WHEN 'INVENTORY_LOAD_REQUEST' THEN 'carga' ELSE 'descarga' END, 'solicitud', a.id::text, i.k,
         (a.metadata->>'erp_sucursal_id')::smallint, (i.x->>'erp_product_id')::int, l.id,
         coalesce((a.metadata->>'origen_vencidos')::boolean, false),
         CASE a.type WHEN 'INVENTORY_LOAD_REQUEST' THEN 1 ELSE -1 END
           * (i.x->>'cantidad')::numeric * coalesce(nullif(i.x->>'factor', '')::numeric, 1),
         (a.metadata->'erp_aplicado'->>'at')::timestamptz
    FROM approval_requests a
    CROSS JOIN LATERAL jsonb_array_elements(a.metadata->'items') WITH ORDINALITY i(x, k)
    LEFT JOIN lotes l ON l.product_id = (i.x->>'erp_product_id')::int
                     AND l.lote = lote_normal(coalesce(i.x->>'numero_lote', i.x->>'lote'))
   WHERE a.type IN ('INVENTORY_LOAD_REQUEST', 'INVENTORY_DISCARD_REQUEST') AND a.status = 'APPROVED'
     AND jsonb_typeof(a.metadata->'items') = 'array' AND a.metadata->>'erp_sucursal_id' ~ '^\d+$'
     AND a.metadata->'erp_aplicado'->>'at' IS NOT NULL
     AND (a.metadata->'erp_aplicado'->>'at')::timestamptz >= v_desde
     AND i.x->>'erp_product_id' ~ '^\d+$' AND (i.x->>'cantidad') ~ '^\d+(\.\d+)?$';
  INSERT INTO _inv_refs SELECT DISTINCT 'solicitud', ref_id FROM _inv_obj WHERE ref_tabla = 'solicitud';

  -- En la corrida completa, también lo ya escrito cuya fuente desapareció.
  IF p_completo THEN
    INSERT INTO _inv_refs SELECT DISTINCT ref_tabla, ref_id FROM inv_movimientos WHERE ref_tabla <> 'inicial';
  END IF;

  WITH refs AS (SELECT DISTINCT ref_tabla, ref_id FROM _inv_refs),
  obj AS (
    SELECT ref_tabla, ref_id, renglon, erp_sucursal_id, product_id, coalesce(lote_id, 0) lk, max(lote_id) lote_id, vencidos,
           sum(unidades) u, min(tipo) tipo, max(ocurrido_at) ocurrido_at
      FROM _inv_obj GROUP BY 1, 2, 3, 4, 5, 6, 8
  ),
  ya AS (
    SELECT m.ref_tabla, m.ref_id, m.renglon, m.erp_sucursal_id, m.product_id, coalesce(m.lote_id, 0) lk, max(m.lote_id) lote_id, m.vencidos,
           sum(m.unidades) u
      FROM inv_movimientos m JOIN refs r ON r.ref_tabla = m.ref_tabla AND r.ref_id = m.ref_id
     GROUP BY 1, 2, 3, 4, 5, 6, 8
  ),
  d AS (
    SELECT coalesce(o.ref_tabla, y.ref_tabla) ref_tabla, coalesce(o.ref_id, y.ref_id) ref_id, coalesce(o.renglon, y.renglon) renglon,
           coalesce(o.erp_sucursal_id, y.erp_sucursal_id) erp_sucursal_id, coalesce(o.product_id, y.product_id) product_id,
           coalesce(o.lote_id, y.lote_id) lote_id, coalesce(o.vencidos, y.vencidos) vencidos,
           coalesce(o.u, 0) - coalesce(y.u, 0) delta, o.u obj_u, o.tipo, o.ocurrido_at
      FROM obj o FULL JOIN ya y
        ON y.ref_tabla = o.ref_tabla AND y.ref_id = o.ref_id AND y.renglon = o.renglon AND y.erp_sucursal_id = o.erp_sucursal_id
       AND y.product_id = o.product_id AND y.lk = o.lk AND y.vencidos = o.vencidos
  )
  INSERT INTO inv_movimientos (ocurrido_at, erp_sucursal_id, product_id, lote_id, vencidos, tipo, unidades, ref_tabla, ref_id, renglon)
  SELECT CASE WHEN d.obj_u IS NOT NULL AND sign(d.delta) = sign(d.obj_u) THEN coalesce(d.ocurrido_at, v_ahora) ELSE v_ahora END,
         d.erp_sucursal_id, d.product_id, d.lote_id, d.vencidos,
         CASE WHEN d.obj_u IS NOT NULL AND sign(d.delta) = sign(d.obj_u) THEN d.tipo
              WHEN d.ref_tabla = 'venta' THEN 'venta_anulada'
              ELSE 'correccion' END,
         d.delta, d.ref_tabla, d.ref_id, d.renglon
    FROM d WHERE abs(d.delta) > 0.0001;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE inv_estado SET ultima_corrida_at = v_ahora,
         ultima_completa_at = CASE WHEN p_completo THEN v_ahora ELSE ultima_completa_at END
   WHERE id;
  RETURN json_build_object('hecho', true, 'completo', p_completo, 'movimientos', v_n,
                           'ms', round(extract(epoch FROM clock_timestamp() - v_ahora) * 1000));
END $$;
REVOKE EXECUTE ON FUNCTION public.inv_alimentar(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inv_alimentar(boolean) TO service_role;

-- ── La comparación de la noche ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.inv_comparar(p_fecha date DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_fecha date := coalesce(p_fecha, (now() AT TIME ZONE 'America/El_Salvador')::date - 1); v_n int;
BEGIN
  IF (SELECT inicio_at FROM inv_estado WHERE id) IS NULL THEN
    RETURN json_build_object('hecho', false, 'motivo', 'sin saldo inicial todavía');
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _inv_cmp (erp_sucursal_id smallint, product_id int, lote_id bigint, vencidos boolean,
                                            portal numeric, espejo numeric, dif numeric, dif_prod numeric, en_generico boolean, lote text) ON COMMIT DROP;
  TRUNCATE _inv_cmp;
  WITH p AS (
    SELECT erp_sucursal_id, product_id, lote_key lk, max(lote_id) lote_id, vencidos, sum(existencia) x
      FROM inv_saldos GROUP BY 1, 2, 3, 5
  ),
  e AS (
    SELECT e.erp_sucursal_id, e.product_id, coalesce(e.lote_id, 0) lk, max(e.lote_id) lote_id, e.vencidos, sum(e.existencia) x
      FROM inv_espejo() e GROUP BY 1, 2, 3, 5
  ),
  j AS (
    SELECT coalesce(p.erp_sucursal_id, e.erp_sucursal_id) erp_sucursal_id, coalesce(p.product_id, e.product_id) product_id,
           coalesce(p.lote_id, e.lote_id) lote_id, coalesce(p.vencidos, e.vencidos) vencidos,
           coalesce(p.x, 0) portal, coalesce(e.x, 0) espejo
      FROM p FULL JOIN e ON e.erp_sucursal_id = p.erp_sucursal_id AND e.product_id = p.product_id AND e.lk = p.lk AND e.vencidos = p.vencidos
  )
  INSERT INTO _inv_cmp
  SELECT j.erp_sucursal_id, j.product_id, j.lote_id, j.vencidos, j.portal, j.espejo, j.portal - j.espejo,
         sum(j.portal - j.espejo) OVER (PARTITION BY j.erp_sucursal_id, j.product_id, j.vencidos),
         coalesce(l.en_generico, false), l.lote
    FROM j LEFT JOIN lotes l ON l.id = j.lote_id
   WHERE j.portal <> 0 OR j.espejo <> 0;

  DELETE FROM inv_diferencias WHERE fecha = v_fecha AND estado = 'abierta';
  INSERT INTO inv_diferencias (fecha, erp_sucursal_id, product_id, lote_id, vencidos, portal, espejo, diferencia, diferencia_producto, causa)
  SELECT v_fecha, c.erp_sucursal_id, c.product_id, c.lote_id, c.vencidos, c.portal, c.espejo, c.dif, c.dif_prod,
         CASE WHEN abs(c.dif_prod) < 0.0001 THEN 'reparto_entre_lotes'
              WHEN c.lote_id IS NULL THEN 'venta_sin_lote'
              WHEN c.en_generico OR c.lote = 'INICIAL' THEN 'generico'
              WHEN EXISTS (SELECT 1 FROM inv_movimientos s
                            WHERE s.tipo = 'traslado_salida' AND s.product_id = c.product_id AND s.ocurrido_at >= now() - interval '15 days'
                              AND NOT EXISTS (SELECT 1 FROM inv_movimientos r WHERE r.ref_tabla = s.ref_tabla AND r.ref_id = s.ref_id
                                                AND r.renglon = s.renglon AND r.tipo = 'traslado_entrada'))
                THEN 'traslado_en_camino'
              ELSE 'sin_explicar' END
    FROM _inv_cmp c
   WHERE abs(c.dif) > 0.0001
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  INSERT INTO inv_cuadre (fecha, erp_sucursal_id, productos, productos_cuadran, lotes, lotes_cuadran, unidades_portal, unidades_espejo, unidades_desvio)
  SELECT v_fecha, c.erp_sucursal_id,
         count(DISTINCT (c.product_id, c.vencidos)),
         count(DISTINCT (c.product_id, c.vencidos)) FILTER (WHERE abs(c.dif_prod) < 0.0001),
         count(*), count(*) FILTER (WHERE abs(c.dif) < 0.0001),
         sum(c.portal), sum(c.espejo),
         (SELECT coalesce(sum(abs(z.d)), 0) FROM (SELECT DISTINCT c2.product_id, c2.vencidos, c2.dif_prod d FROM _inv_cmp c2
                                                  WHERE c2.erp_sucursal_id = c.erp_sucursal_id) z)
    FROM _inv_cmp c GROUP BY c.erp_sucursal_id
  ON CONFLICT (fecha, erp_sucursal_id) DO UPDATE SET
    productos = EXCLUDED.productos, productos_cuadran = EXCLUDED.productos_cuadran, lotes = EXCLUDED.lotes,
    lotes_cuadran = EXCLUDED.lotes_cuadran, unidades_portal = EXCLUDED.unidades_portal,
    unidades_espejo = EXCLUDED.unidades_espejo, unidades_desvio = EXCLUDED.unidades_desvio;

  -- Retención: las diferencias viejas se borran; el kardex no.
  DELETE FROM inv_diferencias WHERE fecha < v_fecha - 180;
  RETURN json_build_object('hecho', true, 'fecha', v_fecha, 'diferencias', v_n);
END $$;
REVOKE EXECUTE ON FUNCTION public.inv_comparar(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inv_comparar(date) TO service_role;

CREATE OR REPLACE FUNCTION public.inv_cierre_nocturno()
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE a json; c json;
BEGIN
  a := public.inv_alimentar(true);
  c := public.inv_comparar(NULL);
  RETURN json_build_object('alimentar', a, 'comparar', c);
END $$;
REVOKE EXECUTE ON FUNCTION public.inv_cierre_nocturno() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inv_cierre_nocturno() TO service_role;

-- ── Lectura (pantalla de Diseño) ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.inv_existencia(p_product integer, p_sucursal smallint DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN json_build_object(
    'inicio_at', (SELECT inicio_at FROM inv_estado WHERE id),
    'lotes', coalesce((
      SELECT json_agg(json_build_object('erp_sucursal_id', x.erp_sucursal_id, 'lote_id', x.lote_id, 'lote', l.lote, 'vence', l.vence,
                                        'vencidos', x.vencidos, 'portal', x.portal, 'espejo', x.espejo)
                      ORDER BY x.erp_sucursal_id, l.vence NULLS LAST, l.lote)
        FROM (SELECT coalesce(s.erp_sucursal_id, e.erp_sucursal_id) erp_sucursal_id, coalesce(s.lote_id, e.lote_id) lote_id,
                     coalesce(s.vencidos, e.vencidos) vencidos, coalesce(s.existencia, 0) portal, coalesce(e.existencia, 0) espejo
                FROM (SELECT * FROM inv_saldos WHERE product_id = p_product AND (p_sucursal IS NULL OR erp_sucursal_id = p_sucursal)) s
                FULL JOIN (SELECT e.* FROM inv_espejo() e
                            WHERE e.product_id = p_product AND (p_sucursal IS NULL OR e.erp_sucursal_id = p_sucursal)) e
                  ON e.erp_sucursal_id = s.erp_sucursal_id AND coalesce(e.lote_id, 0) = s.lote_key AND e.vencidos = s.vencidos) x
        LEFT JOIN lotes l ON l.id = x.lote_id
       WHERE x.portal <> 0 OR x.espejo <> 0), '[]'::json),
    'en_camino', coalesce((
      SELECT json_agg(json_build_object('ref', s.ref_id, 'desde', s.erp_sucursal_id, 'hacia', t.hacia, 'lote_id', s.lote_id,
                                        'unidades', -s.unidades, 'enviado_at', s.ocurrido_at) ORDER BY s.ocurrido_at)
        FROM inv_movimientos s
        LEFT JOIN lote_traslados t ON t.fuente || ':' || t.fuente_id = s.ref_id AND t.renglon = s.renglon
                                  AND coalesce(t.lote_id, 0) = coalesce(s.lote_id, 0)
       WHERE s.product_id = p_product AND s.tipo = 'traslado_salida' AND s.ocurrido_at >= now() - interval '30 days'
         AND (p_sucursal IS NULL OR s.erp_sucursal_id = p_sucursal OR t.hacia = p_sucursal)
         AND NOT EXISTS (SELECT 1 FROM inv_movimientos r WHERE r.ref_tabla = s.ref_tabla AND r.ref_id = s.ref_id
                           AND r.renglon = s.renglon AND r.tipo = 'traslado_entrada')), '[]'::json));
END $$;

CREATE OR REPLACE FUNCTION public.inv_kardex(p_product integer, p_sucursal smallint, p_desde date DEFAULT NULL, p_hasta date DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT json_agg(json_build_object('id', k.id, 'ocurrido_at', k.ocurrido_at, 'tipo', k.tipo, 'lote_id', k.lote_id, 'lote', l.lote,
                                      'vence', l.vence, 'vencidos', k.vencidos, 'unidades', k.unidades, 'existencia_despues', k.despues,
                                      'ref_tabla', k.ref_tabla, 'ref_id', k.ref_id) ORDER BY k.ocurrido_at, k.id)
      FROM (SELECT m.*, sum(m.unidades) OVER (ORDER BY m.ocurrido_at, m.id) despues
              FROM inv_movimientos m WHERE m.product_id = p_product AND m.erp_sucursal_id = p_sucursal) k
      LEFT JOIN lotes l ON l.id = k.lote_id
     WHERE (p_desde IS NULL OR (k.ocurrido_at AT TIME ZONE 'America/El_Salvador')::date >= p_desde)
       AND (p_hasta IS NULL OR (k.ocurrido_at AT TIME ZONE 'America/El_Salvador')::date <= p_hasta)), '[]'::json);
END $$;

CREATE OR REPLACE FUNCTION public.inv_diferencias_lista(p_fecha date DEFAULT NULL, p_sucursal smallint DEFAULT NULL, p_estado text DEFAULT 'abierta')
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_fecha date := coalesce(p_fecha, (SELECT max(fecha) FROM inv_cuadre));
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT json_agg(json_build_object('id', d.id, 'fecha', d.fecha, 'erp_sucursal_id', d.erp_sucursal_id, 'product_id', d.product_id,
                                      'producto', p.nombre, 'lote_id', d.lote_id, 'lote', l.lote, 'vence', l.vence, 'vencidos', d.vencidos,
                                      'portal', d.portal, 'espejo', d.espejo, 'diferencia', d.diferencia,
                                      'diferencia_producto', d.diferencia_producto, 'causa', d.causa, 'estado', d.estado,
                                      'nota', d.nota, 'revisada_at', d.revisada_at)
                    ORDER BY abs(d.diferencia_producto) DESC, p.nombre, l.vence NULLS LAST)
      FROM inv_diferencias d
      LEFT JOIN products p ON p.id = d.product_id
      LEFT JOIN lotes l ON l.id = d.lote_id
     WHERE d.fecha = v_fecha AND (p_sucursal IS NULL OR d.erp_sucursal_id = p_sucursal)
       AND (p_estado IS NULL OR d.estado = p_estado)), '[]'::json);
END $$;

CREATE OR REPLACE FUNCTION public.inv_diferencia_resolver(p_id bigint, p_estado text, p_nota text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_emp uuid := public.auth_employee_id(); v_id bigint;
BEGIN
  IF v_emp IS NULL OR NOT (SELECT public.auth_has_module_permission('inventario', 'can_edit')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_estado NOT IN ('explicada', 'ajustada', 'abierta') THEN RAISE EXCEPTION 'Estado no válido.'; END IF;
  IF p_estado <> 'abierta' AND nullif(btrim(coalesce(p_nota, '')), '') IS NULL THEN RAISE EXCEPTION 'Escribe qué pasó.'; END IF;
  UPDATE inv_diferencias SET estado = p_estado, nota = nullif(left(btrim(coalesce(p_nota, '')), 500), ''),
         revisada_por = CASE WHEN p_estado = 'abierta' THEN NULL ELSE v_emp END,
         revisada_at = CASE WHEN p_estado = 'abierta' THEN NULL ELSE now() END
   WHERE id = p_id RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'Esa diferencia no existe.'; END IF;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'INVENTARIO_DIFERENCIA_REVISADA', p_id::text, jsonb_build_object('estado', p_estado, 'nota', p_nota), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'id', v_id, 'estado', p_estado);
END $$;

CREATE OR REPLACE FUNCTION public.inv_resumen_sombra(p_fecha date DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_fecha date := coalesce(p_fecha, (SELECT max(fecha) FROM inv_cuadre));
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN json_build_object(
    'fecha', v_fecha,
    'inicio_at', (SELECT inicio_at FROM inv_estado WHERE id),
    'ultima_corrida_at', (SELECT ultima_corrida_at FROM inv_estado WHERE id),
    'sucursales', coalesce((SELECT json_agg(json_build_object('erp_sucursal_id', c.erp_sucursal_id, 'productos', c.productos,
                                                             'productos_cuadran', c.productos_cuadran, 'lotes', c.lotes,
                                                             'lotes_cuadran', c.lotes_cuadran, 'unidades_portal', c.unidades_portal,
                                                             'unidades_espejo', c.unidades_espejo, 'unidades_desvio', c.unidades_desvio)
                                           ORDER BY c.erp_sucursal_id)
                              FROM inv_cuadre c WHERE c.fecha = v_fecha), '[]'::json),
    'causas', coalesce((SELECT json_object_agg(z.causa, z.n) FROM (SELECT causa, count(*) n FROM inv_diferencias
                                                                   WHERE fecha = v_fecha AND estado = 'abierta' GROUP BY causa) z), '{}'::json),
    'historia', coalesce((SELECT json_agg(json_build_object('fecha', h.fecha, 'productos', h.p, 'productos_cuadran', h.pc,
                                                           'unidades_desvio', h.u) ORDER BY h.fecha)
                            FROM (SELECT fecha, sum(productos) p, sum(productos_cuadran) pc, sum(unidades_desvio) u
                                    FROM inv_cuadre WHERE fecha > v_fecha - 60 GROUP BY fecha) h), '[]'::json));
END $$;

REVOKE EXECUTE ON FUNCTION public.inv_existencia(integer, smallint) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.inv_kardex(integer, smallint, date, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.inv_diferencias_lista(date, smallint, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.inv_diferencia_resolver(bigint, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.inv_resumen_sombra(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inv_existencia(integer, smallint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inv_kardex(integer, smallint, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inv_diferencias_lista(date, smallint, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inv_diferencia_resolver(bigint, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inv_resumen_sombra(date) TO authenticated, service_role;

-- ── Crons ──────────────────────────────────────────────────────────────────
-- Cada 10 min en horario de sala; la noche (00:35 SV), después de
-- `lotes-cierre-del-dia`, la corrida completa y la comparación. La primera
-- noche toma el saldo inicial con las sucursales cerradas.
SELECT cron.schedule('inventario-propio-alimentar', '7-59/10 12-23,0-5 * * *', $c$SELECT public.inv_alimentar(false)$c$);
SELECT cron.schedule('inventario-propio-cierre', '35 6 * * *', $c$SELECT public.inv_cierre_nocturno()$c$);
