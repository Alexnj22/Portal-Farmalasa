SET lock_timeout = '5s';

-- Conteo por zonas (2026-12-22). Varias personas cuentan el mismo lote en
-- lugares distintos: cada una deja su ANOTACIÓN y el renglón del conteo es la
-- suma. Finalizar, recontar y aprobar siguen leyendo el renglón, sin cambios.
-- La clave la pone el teléfono: un reintento no duplica. `contado_el` es la hora
-- en que se contó, no la hora en que llegó: sin internet pueden separarse horas.

CREATE TABLE public.sucursal_ubicaciones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id bigint NOT NULL REFERENCES public.branches(id),
  zona text NOT NULL CHECK (btrim(zona) <> '' AND length(zona) <= 60),
  nombre text NOT NULL CHECK (btrim(nombre) <> '' AND length(nombre) <= 60),
  orden integer NOT NULL DEFAULT 0,
  activa boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sucursal_ubicaciones_nombre_idx ON public.sucursal_ubicaciones (branch_id, lower(btrim(zona)), lower(btrim(nombre)));

CREATE TABLE public.conteo_zonas (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conteo_id uuid NOT NULL REFERENCES public.conteos_inventario(id) ON DELETE CASCADE,
  nombre text NOT NULL CHECK (btrim(nombre) <> '' AND length(nombre) <= 60),
  estado text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE','CONTANDO','LISTA')),
  orden integer NOT NULL DEFAULT 0,
  terminada_por uuid, terminada_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX conteo_zonas_nombre_idx ON public.conteo_zonas (conteo_id, lower(btrim(nombre)));

-- Quiénes cuentan cada zona: tomarla no saca a quien ya estaba.
CREATE TABLE public.conteo_zona_personas (
  zona_id bigint NOT NULL REFERENCES public.conteo_zonas(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (zona_id, employee_id)
);
CREATE INDEX conteo_zona_personas_persona_idx ON public.conteo_zona_personas (employee_id);

CREATE TABLE public.conteo_anotaciones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clave uuid NOT NULL UNIQUE,
  conteo_id uuid NOT NULL REFERENCES public.conteos_inventario(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES public.conteo_inventario_items(id) ON DELETE CASCADE,
  zona_id bigint REFERENCES public.conteo_zonas(id) ON DELETE SET NULL,
  ubicacion_id bigint REFERENCES public.sucursal_ubicaciones(id) ON DELETE SET NULL,
  cantidad integer NOT NULL CHECK (cantidad >= 0),
  recuento boolean NOT NULL DEFAULT false, -- si hay recuento, vale el recuento
  vencido boolean NOT NULL DEFAULT false, -- lo contado está vencido: se aparta al aprobar
  precio_impreso numeric CHECK (precio_impreso > 0),
  precio_unidades integer CHECK (precio_unidades > 0), -- cuántas unidades trae el empaque que lleva ese precio
  contado_por uuid,
  contado_el timestamptz NOT NULL,
  anulada_por uuid, anulada_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conteo_anotaciones_item_idx ON public.conteo_anotaciones (item_id) WHERE anulada_at IS NULL;
CREATE INDEX conteo_anotaciones_item_fk_idx ON public.conteo_anotaciones (item_id);
CREATE INDEX conteo_anotaciones_conteo_idx ON public.conteo_anotaciones (conteo_id, id DESC);
CREATE INDEX conteo_anotaciones_zona_idx ON public.conteo_anotaciones (zona_id);
CREATE INDEX conteo_anotaciones_ubicacion_idx ON public.conteo_anotaciones (ubicacion_id);

-- La existencia y las ventas se leen por separado y con atraso (la venta, 32 s de
-- mediana y 64 s en el 99 %). El renglón guarda qué existencia se leyó y de qué
-- hora es; la que había AL CONTAR sale de ahí. `asentado_at` vacío = provisional:
-- todavía puede llegar algo de esos minutos.
-- `por_recontar`: por qué se tiene que recontar (hoy: 'SE_MOVIO_AL_CONTAR').
ALTER TABLE public.conteo_inventario_items
  ADD COLUMN IF NOT EXISTS por_recontar text,
  ADD COLUMN IF NOT EXISTS existencia_base integer,
  ADD COLUMN IF NOT EXISTS existencia_al timestamptz,
  ADD COLUMN IF NOT EXISTS asentado_at timestamptz;
CREATE INDEX IF NOT EXISTS conteo_items_sin_asentar_idx ON public.conteo_inventario_items (conteo_id) WHERE existencia_al IS NOT NULL AND asentado_at IS NULL;

ALTER TABLE public.sucursal_ubicaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conteo_zonas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conteo_anotaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conteo_zona_personas ENABLE ROW LEVEL SECURITY;
CREATE POLICY bloqueo_global ON public.sucursal_ubicaciones AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY bloqueo_global ON public.conteo_zonas AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY bloqueo_global ON public.conteo_zona_personas AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY bloqueo_global ON public.conteo_anotaciones AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY sucursal_ubicaciones_select ON public.sucursal_ubicaciones FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('conteo_inventario','can_view'))
    AND ((SELECT public.auth_module_scope('conteo_inventario')) = 'ALL' OR branch_id = (SELECT public.auth_employee_branch_id())));
-- `conteos_inventario` ya filtra por alcance con su propia policy.
CREATE POLICY conteo_zonas_select ON public.conteo_zonas FOR SELECT TO authenticated
  USING (conteo_id IN (SELECT c.id FROM public.conteos_inventario c));
CREATE POLICY conteo_zona_personas_select ON public.conteo_zona_personas FOR SELECT TO authenticated
  USING (zona_id IN (SELECT z.id FROM public.conteo_zonas z));
CREATE POLICY conteo_anotaciones_select ON public.conteo_anotaciones FOR SELECT TO authenticated
  USING (conteo_id IN (SELECT c.id FROM public.conteos_inventario c));
REVOKE ALL ON public.sucursal_ubicaciones, public.conteo_zonas, public.conteo_zona_personas, public.conteo_anotaciones FROM anon, authenticated;
GRANT SELECT ON public.sucursal_ubicaciones, public.conteo_zonas, public.conteo_zona_personas, public.conteo_anotaciones TO authenticated;
GRANT ALL ON public.sucursal_ubicaciones, public.conteo_zonas, public.conteo_zona_personas, public.conteo_anotaciones TO service_role;

-- Hasta qué hora está leído cada cosa de la sucursal. Sólo cuentan las lecturas
-- que terminaron bien. Vacío = esa sucursal no se lee por ahí.
CREATE FUNCTION public.conteo_leido_hasta(p_branch bigint, OUT existencia timestamptz, OUT ventas timestamptz, OUT movimientos timestamptz)
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT (SELECT min(u.t) FROM erp_sucursal_map m CROSS JOIN LATERAL (
            SELECT max(l.synced_at) t FROM inventory_sync_log l WHERE l.erp_sucursal_id = m.erp_sucursal_id AND l.success AND l.is_vencidos = false) u WHERE m.branch_id = p_branch),
         (SELECT max(l.ran_at) FROM sync_log l WHERE l.branch_id = p_branch AND l.success AND l.fini >= (now() AT TIME ZONE 'America/El_Salvador')::date - 3
             AND l.ffin >= (l.ran_at AT TIME ZONE 'America/El_Salvador')::date),
         (SELECT e.ultima_corrida_at FROM inv_estado e WHERE e.inicio_at IS NOT NULL LIMIT 1);
$$;

-- Lo que se movió de un producto+lote en la sucursal, en unidades (negativo =
-- salió). Las ventas, de la factura; el resto, del kardex propio.
CREATE FUNCTION public.conteo_movimientos(p_branch bigint, p_producto integer, p_lote text, p_desde timestamptz, p_hasta timestamptz)
RETURNS TABLE (cuando timestamptz, unidades numeric, es_venta boolean)
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT (s.fecha + s.hora) AT TIME ZONE 'America/El_Salvador', -(it.cantidad * coalesce(it.factor_unidades, 1))::numeric, true
    FROM sales_invoices s JOIN sales_invoice_items it ON it.invoice_id = s.id
   WHERE s.branch_id = p_branch AND it.erp_product_id = p_producto AND venta_valida(s.estado)
     AND s.fecha BETWEEN (p_desde AT TIME ZONE 'America/El_Salvador')::date AND (p_hasta AT TIME ZONE 'America/El_Salvador')::date
     AND (s.fecha + s.hora) BETWEEN (p_desde AT TIME ZONE 'America/El_Salvador') AND (p_hasta AT TIME ZONE 'America/El_Salvador')
     AND lote_normal(it.lote) = lote_normal(p_lote)
  UNION ALL
  SELECT m.ocurrido_at, m.unidades, false
    FROM inv_movimientos m
    JOIN erp_sucursal_map e ON e.erp_sucursal_id = m.erp_sucursal_id AND e.branch_id = p_branch
    LEFT JOIN lotes l ON l.id = m.lote_id
   WHERE m.product_id = p_producto AND NOT m.vencidos
     AND m.tipo IN ('compra','traslado_salida','traslado_entrada','carga','descarga','vencido','devolucion_cliente','devolucion_proveedor')
     AND m.ocurrido_at BETWEEN p_desde AND p_hasta AND lote_normal(l.lote) = lote_normal(p_lote);
$$;

-- Productos con un traslado ya hecho que el kardex todavía no leyó: se leen dos
-- veces por hora, así que «leído hasta» no los cubre. Con uno de esos en medio,
-- el renglón espera. Pasadas 3 horas ya no se espera: ése no va a llegar.
CREATE INDEX IF NOT EXISTS pedido_traslado_linea_updated_idx ON public.pedido_traslado_linea (updated_at);
CREATE FUNCTION public.conteo_traslados_por_leer(p_branch bigint, p_productos integer[], p_desde timestamptz, p_hasta timestamptz) RETURNS SETOF integer
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  WITH e AS MATERIALIZED (SELECT erp_sucursal_id::text s FROM erp_sucursal_map WHERE branch_id = p_branch AND EXISTS (SELECT 1 FROM inv_estado WHERE inicio_at IS NOT NULL)),
  t AS (
    SELECT 'pedido:' || l.id ref, l.erp_product_id pid, '6' de, l.erp_sucursal_id::text a, coalesce(l.enviado_at, l.created_at) sale,
           CASE WHEN l.estado = 'recibida' THEN coalesce(l.recibido_at, l.updated_at) END entra
      FROM pedido_traslado_linea l WHERE l.updated_at > now() - interval '3 hours' AND l.estado IN ('enviada','recibiendo','recibida')
    UNION ALL
    SELECT 'envio:' || l.id, l.erp_product_id, r.metadata->>'origen_erp_sucursal_id', r.metadata->>'erp_sucursal_id', l.enviado_at,
           CASE WHEN l.estado IN ('aceptada','devuelta_recibida') THEN coalesce(l.recibido_at, l.decidido_at) END
      FROM envio_linea l JOIN approval_requests r ON r.id = l.request_id
     WHERE l.updated_at > now() - interval '3 hours' AND l.estado IN ('enviada','aceptada','devuelta','devuelta_recibida','no_llego')
    UNION ALL
    SELECT 'envio_vuelta:' || l.id, l.erp_product_id, r.metadata->>'erp_sucursal_id', r.metadata->>'origen_erp_sucursal_id', coalesce(l.decidido_at, l.recibido_at, l.devuelto_at), l.devuelto_at
      FROM envio_linea l JOIN approval_requests r ON r.id = l.request_id
     WHERE l.updated_at > now() - interval '3 hours' AND l.estado = 'devuelta_recibida'
    UNION ALL
    SELECT 'sucursal:' || r.id, (d->>'erp_product_id')::int, r.metadata->'erp_traslado'->>'erp_sucursal_origen', r.metadata->'erp_traslado'->>'erp_sucursal_destino',
           coalesce(nullif(r.metadata->'erp_traslado'->>'at', '')::timestamptz, r.created_at),
           CASE WHEN r.metadata ? 'erp_recibido' THEN coalesce(nullif(r.metadata->'erp_recibido'->>'at', '')::timestamptz, r.updated_at) END
      FROM approval_requests r
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.metadata->'erp_traslado'->'detalle') = 'array' THEN r.metadata->'erp_traslado'->'detalle' ELSE '[]' END) d
     WHERE r.updated_at > now() - interval '3 hours' AND r.type IN ('INVENTORY_TRANSFER_REQUEST','INVENTORY_TRANSFER_PUSH') AND d->>'erp_product_id' ~ '^\d+$')
  SELECT DISTINCT t.pid FROM t
   WHERE (p_productos IS NULL OR t.pid = ANY (p_productos))
     AND ((t.de IN (SELECT s FROM e) AND t.sale BETWEEN p_desde AND p_hasta
           AND NOT EXISTS (SELECT 1 FROM inv_movimientos m WHERE m.ref_tabla = 'traslado' AND m.ref_id = t.ref AND m.product_id = t.pid AND m.tipo = 'traslado_salida'))
       OR (t.a IN (SELECT s FROM e) AND t.entra BETWEEN p_desde AND p_hasta
           AND NOT EXISTS (SELECT 1 FROM inv_movimientos m WHERE m.ref_tabla = 'traslado' AND m.ref_id = t.ref AND m.product_id = t.pid AND m.tipo = 'traslado_entrada')));
$$;

-- El renglón, rehecho desde sus anotaciones. Quien llama ya lo tiene bloqueado.
-- `p_leer`: tomar otra vez la existencia (al anotar); si no, se rehace la cuenta
-- con la que ya se tenía (al llegar una venta que faltaba).
CREATE FUNCTION public.conteo_rehacer_item(p_item uuid, p_leer boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql SET search_path = public, extensions AS $$
DECLARE
  v_i conteo_inventario_items; v_c conteos_inventario; a record; m record; h record;
  v_base int; v_al timestamptz; v_sis int; v_factor int; v_aviso text; v_asentado timestamptz := now(); v_de timestamptz; v_a timestamptz; v_rec boolean;
BEGIN
  SELECT * INTO v_i FROM conteo_inventario_items WHERE id = p_item;
  SELECT * INTO v_c FROM conteos_inventario WHERE id = v_i.conteo_id;
  v_rec := EXISTS (SELECT 1 FROM conteo_anotaciones WHERE item_id = p_item AND recuento AND anulada_at IS NULL);
  SELECT count(*) n, sum(cantidad)::int total, min(contado_el) desde, max(contado_el) hasta,
         (array_agg(contado_por ORDER BY contado_el DESC, id DESC))[1] quien
    INTO a FROM conteo_anotaciones WHERE item_id = p_item AND anulada_at IS NULL AND recuento = v_rec;

  v_base := v_i.existencia_base; v_al := v_i.existencia_al;
  SELECT * INTO h FROM conteo_leido_hasta(v_c.branch_id);
  IF p_leer OR v_al IS NULL THEN
    v_base := conteo_sistema_del_item(p_item); v_al := coalesce(h.existencia, now());
  END IF;
  v_sis := v_base;

  IF a.n > 0 AND v_c.fuente_sistema = 'VIVO' AND NOT v_i.es_agregado_manual AND NOT v_i.is_vencidos THEN
    v_factor := coalesce(substring(v_i.grupo_key FROM '^F(\d+)$')::int, substring(v_i.detalle FROM '^\s*1\s*[xX]\s*(\d+)\s*$')::int);
    v_de := least(a.hasta, v_al); v_a := greatest(a.hasta, v_al);
    SELECT coalesce(sum(x.unidades) FILTER (WHERE x.cuando > v_de AND x.cuando <= v_a), 0) entre,
           coalesce(bool_or(NOT x.es_venta AND x.cuando BETWEEN v_de - interval '5 minutes' AND v_a + interval '5 minutes'), false) otro,
           coalesce(bool_or(x.cuando > a.desde AND x.cuando <= a.hasta), false) entre_zonas,
           coalesce(sum(x.unidades) FILTER (WHERE x.cuando BETWEEN a.hasta - interval '2 minutes' AND a.hasta), 0) antes,
           coalesce(sum(x.unidades) FILTER (WHERE x.cuando > a.hasta AND x.cuando <= a.hasta + interval '2 minutes'), 0) despues,
           coalesce(bool_or(h.existencia IS NOT NULL AND x.cuando BETWEEN v_al - interval '20 seconds' AND v_al + interval '75 seconds'), false) en_la_lectura
      INTO m FROM conteo_movimientos(v_c.branch_id, v_i.erp_product_id, v_i.lote, least(a.desde, v_al) - interval '5 minutes', v_a + interval '5 minutes') x;

    IF m.entre <> 0 THEN
      IF v_factor IS NULL OR m.entre % v_factor <> 0 OR EXISTS (
           SELECT 1 FROM conteo_inventario_items o WHERE o.conteo_id = v_i.conteo_id AND o.id <> p_item
              AND o.erp_product_id = v_i.erp_product_id AND NOT o.is_vencidos AND lote_normal(o.lote) = lote_normal(v_i.lote)) THEN
        v_aviso := 'SE_MOVIO_AL_CONTAR';   -- no se sabe de qué presentación o fecha salió: no se adivina
      ELSIF a.hasta <= v_al THEN v_sis := v_base - (m.entre / v_factor)::int;
      ELSE v_sis := v_base + (m.entre / v_factor)::int;
      END IF;
    END IF;
    -- Contado en dos momentos y en medio se movió: no se sabe de qué zona.
    IF m.entre_zonas THEN v_aviso := 'SE_MOVIO_AL_CONTAR'; END IF;
    IF a.total <> v_sis THEN
      -- La diferencia es justo lo que se vendió mientras se contaba, o hubo un
      -- movimiento cuya hora exacta no se sabe.
      IF m.otro OR (m.antes <> 0 AND (a.total - v_sis) * coalesce(v_factor, 1) = -m.antes)
                OR (m.despues <> 0 AND (a.total - v_sis) * coalesce(v_factor, 1) = m.despues) THEN v_aviso := 'SE_MOVIO_AL_CONTAR'; END IF;
    END IF;

    -- ¿Puede faltar algo de esos minutos?
    IF m.en_la_lectura
       OR (h.ventas IS NOT NULL AND h.ventas < v_a + interval '75 seconds')
       OR (h.movimientos IS NOT NULL AND h.movimientos < v_a)
       OR EXISTS (SELECT 1 FROM conteo_traslados_por_leer(v_c.branch_id, ARRAY[v_i.erp_product_id], least(a.desde, v_al) - interval '5 minutes', v_a + interval '5 minutes')) THEN v_asentado := NULL; END IF;
  END IF;

  UPDATE conteo_inventario_items
     SET fisico_cantidad = CASE WHEN a.n > 0 THEN a.total END,
         sistema_cantidad = v_sis,
         diferencia = CASE WHEN a.n > 0 THEN a.total - v_sis END,
         estado_item = CASE WHEN a.n = 0 THEN 'PENDIENTE' WHEN a.total = 0 AND v_sis > 0 THEN 'SIN_UBICAR' ELSE 'CONTADO' END,
         contado_por = CASE WHEN v_rec THEN contado_por ELSE a.quien END, contado_at = CASE WHEN v_rec THEN contado_at ELSE a.hasta END, por_recontar = v_aviso,
         existencia_base = CASE WHEN a.n > 0 THEN v_base END, existencia_al = CASE WHEN a.n > 0 THEN v_al END,
         asentado_at = CASE WHEN a.n > 0 THEN v_asentado END
   WHERE id = p_item;
END $$;

-- Rehace lo provisional y lo que recibió una venta o un movimiento atrasados. El
-- minuto de margen: `created_at` es la hora en que EMPEZÓ quien lo escribió. Devuelve lo que
-- sigue sin asentar y desde cuándo no se lee.
CREATE FUNCTION public.conteo_asentar(p_conteo_id uuid, p_max integer DEFAULT 1000) RETURNS json
LANGUAGE plpgsql SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario; r record; v_faltan int; h record; v_desde timestamptz; v_movidos int[]; v_erp smallint[]; v_tras int := 0;
BEGIN
  SELECT * INTO v_c FROM conteos_inventario WHERE id = p_conteo_id;
  IF v_c.status IN ('BORRADOR','EN_PROGRESO','FINALIZADO') THEN
    SELECT * INTO h FROM conteo_leido_hasta(v_c.branch_id);
    SELECT array_agg(e.erp_sucursal_id) INTO v_erp FROM erp_sucursal_map e WHERE e.branch_id = v_c.branch_id;
    -- Lo que no se vendió ni se movió desde que se contó no cambia de cuenta: se
    -- asienta junto. Uno por uno, 4,000 renglones tardaban 10 segundos.
    SELECT min(least(i.contado_at, i.recontado_at, i.existencia_al)) - interval '1 day' INTO v_desde FROM conteo_inventario_items i
     WHERE i.conteo_id = p_conteo_id AND i.existencia_al IS NOT NULL AND i.asentado_at IS NULL;
    IF v_desde IS NOT NULL THEN
      SELECT coalesce(array_agg(DISTINCT q.pid), '{}') INTO v_movidos FROM (
        SELECT it.erp_product_id pid FROM sales_invoices s JOIN sales_invoice_items it ON it.invoice_id = s.id
         WHERE s.branch_id = v_c.branch_id AND s.fecha >= (v_desde AT TIME ZONE 'America/El_Salvador')::date
        UNION SELECT m.product_id FROM inv_movimientos m
         WHERE m.erp_sucursal_id IN (SELECT e.erp_sucursal_id FROM erp_sucursal_map e WHERE e.branch_id = v_c.branch_id) AND m.ocurrido_at >= v_desde
           AND m.product_id IN (SELECT i.erp_product_id FROM conteo_inventario_items i WHERE i.conteo_id = p_conteo_id)
        UNION SELECT t FROM conteo_traslados_por_leer(v_c.branch_id, NULL, v_desde, now()) t) q WHERE q.pid IS NOT NULL;
      UPDATE conteo_inventario_items u SET asentado_at = now()
        FROM (SELECT i.id FROM conteo_inventario_items i
               WHERE i.conteo_id = p_conteo_id AND i.existencia_al IS NOT NULL AND i.asentado_at IS NULL AND i.por_recontar IS NULL
                 AND i.sistema_cantidad = i.existencia_base AND i.fisico_cantidad IS NOT NULL AND NOT (i.erp_product_id = ANY (v_movidos))
                 AND (h.ventas IS NULL OR h.ventas >= greatest(i.contado_at, i.recontado_at, i.existencia_al) + interval '75 seconds')
                 AND (h.movimientos IS NULL OR h.movimientos >= greatest(i.contado_at, i.recontado_at, i.existencia_al))
               FOR UPDATE SKIP LOCKED) q WHERE u.id = q.id;
    END IF;
    FOR r IN
      SELECT i.id, false leer FROM conteo_inventario_items i
       WHERE i.conteo_id = p_conteo_id AND i.existencia_al IS NOT NULL AND i.asentado_at IS NULL
         AND (h.ventas IS NULL OR h.ventas >= greatest(i.contado_at, i.recontado_at, i.existencia_al) + interval '75 seconds')
         AND (h.movimientos IS NULL OR h.movimientos >= greatest(i.contado_at, i.recontado_at, i.existencia_al))
      UNION
      SELECT i.id, false FROM sales_invoices s JOIN sales_invoice_items it ON it.invoice_id = s.id
        JOIN conteo_inventario_items i ON i.conteo_id = p_conteo_id AND i.erp_product_id = it.erp_product_id AND i.asentado_at IS NOT NULL
       WHERE s.branch_id = v_c.branch_id AND s.fecha >= (v_c.created_at AT TIME ZONE 'America/El_Salvador')::date
         AND s.created_at > i.asentado_at - interval '1 minute' AND (s.fecha + s.hora) AT TIME ZONE 'America/El_Salvador' <= greatest(i.contado_at, i.recontado_at, i.existencia_al) + interval '75 seconds'
         AND (s.fecha + s.hora) AT TIME ZONE 'America/El_Salvador' >= least((SELECT min(a.contado_el) FROM conteo_anotaciones a WHERE a.item_id = i.id AND a.anulada_at IS NULL), coalesce(i.recontado_at, i.contado_at), i.existencia_al) - interval '2 minutes'
      UNION   -- Un traslado (o una carga) que se supo después de asentar.
      SELECT i.id, false FROM conteo_inventario_items i
        JOIN inv_movimientos m ON m.product_id = i.erp_product_id AND m.erp_sucursal_id = ANY (v_erp) AND m.ocurrido_at >= v_c.created_at - interval '1 hour'
       WHERE i.conteo_id = p_conteo_id AND i.asentado_at IS NOT NULL AND i.existencia_al IS NOT NULL AND NOT i.is_vencidos AND NOT m.vencidos
         AND m.tipo IN ('compra','traslado_salida','traslado_entrada','carga','descarga','vencido','devolucion_cliente','devolucion_proveedor')
         AND m.created_at > i.asentado_at - interval '1 minute'
         AND m.ocurrido_at <= greatest(i.contado_at, i.recontado_at, i.existencia_al) + interval '5 minutes'
         AND m.ocurrido_at >= least((SELECT min(a.contado_el) FROM conteo_anotaciones a WHERE a.item_id = i.id AND a.anulada_at IS NULL), coalesce(i.recontado_at, i.contado_at), i.existencia_al) - interval '5 minutes'
      LIMIT greatest(p_max, 1)
    LOOP
      -- Quien está anotando en ese renglón lo rehace él mismo.
      PERFORM 1 FROM conteo_inventario_items WHERE id = r.id FOR UPDATE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
      PERFORM conteo_rehacer_item(r.id, false);
      -- Una venta a segundos de la lectura: con esa existencia no se sabe. Otra.
      IF (SELECT asentado_at IS NULL FROM conteo_inventario_items WHERE id = r.id) THEN PERFORM conteo_rehacer_item(r.id, true); END IF;
    END LOOP;
  END IF;
  SELECT count(*) INTO v_faltan FROM conteo_inventario_items WHERE conteo_id = p_conteo_id AND existencia_al IS NOT NULL AND asentado_at IS NULL;
  SELECT * INTO h FROM conteo_leido_hasta(v_c.branch_id);
  IF v_faltan > 0 THEN   -- los que esperan un traslado: hasta unos 45 minutos
    SELECT count(*) INTO v_tras FROM conteo_inventario_items i WHERE i.conteo_id = p_conteo_id AND i.existencia_al IS NOT NULL AND i.asentado_at IS NULL
       AND i.erp_product_id IN (SELECT t FROM conteo_traslados_por_leer(v_c.branch_id, NULL, v_c.created_at - interval '1 hour', now()) t);
  END IF;
  RETURN json_build_object('faltan', v_faltan, 'esperan_traslado', v_tras, 'leido_hasta', least(h.existencia, h.ventas, h.movimientos),
    'detenido', coalesce(least(h.existencia, h.ventas) < now() - interval '5 minutes' OR h.movimientos < now() - interval '25 minutes', false));
END $$;

-- Dirige el conteo (arma zonas, corrige lo de otros) quien aprueba o quien abrió el conteo.
CREATE FUNCTION public.conteo_puede_dirigir(p_c public.conteos_inventario) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT coalesce(auth_has_module_permission('conteo_inventario', 'can_approve'), false) OR coalesce(p_c.created_by = auth_employee_id(), false);
$$;

CREATE FUNCTION public.conteo_anotar(
  p_conteo_id uuid, p_clave uuid, p_cantidad integer, p_contado_el timestamptz,
  p_item_id uuid DEFAULT NULL, p_producto integer DEFAULT NULL, p_presentacion text DEFAULT NULL, p_lote text DEFAULT NULL,
  p_vence date DEFAULT NULL, p_vencidos boolean DEFAULT false,
  p_zona_id bigint DEFAULT NULL, p_ubicacion_id bigint DEFAULT NULL, p_precio numeric DEFAULT NULL, p_precio_unidades integer DEFAULT NULL, p_reloj timestamptz DEFAULT NULL,
  p_reemplaza jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_c conteos_inventario; v_i conteo_inventario_items; v_a conteo_anotaciones; v_vieja conteo_anotaciones; v_yo uuid := auth_employee_id();
  -- `p_reloj`: la hora que marca el teléfono al enviar. Si va adelantado o
  -- atrasado, la hora del conteo se corrige lo mismo.
  v_el timestamptz := least(coalesce(p_contado_el + CASE WHEN abs(extract(epoch FROM now() - p_reloj)) > 15 THEN now() - p_reloj ELSE interval '0' END, now()), now()); v_item uuid := p_item_id; v_prod int := p_producto; v_antes int; v_area boolean; r record;
BEGIN
  SELECT * INTO v_c FROM conteos_inventario WHERE id = p_conteo_id FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_edit'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND v_c.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;

  -- El reintento se contesta antes de mirar si el conteo sigue abierto.
  SELECT * INTO v_a FROM conteo_anotaciones WHERE clave = p_clave;
  IF FOUND THEN
    IF v_a.conteo_id <> p_conteo_id THEN RAISE EXCEPTION 'CLAVE_DE_OTRO_CONTEO'; END IF;
    RETURN jsonb_build_object('id', v_a.id, 'item_id', v_a.item_id, 'repetida', true);
  END IF;
  IF v_c.status NOT IN ('BORRADOR','EN_PROGRESO') THEN RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE'; END IF;
  IF p_cantidad IS NULL OR p_cantidad < 0 THEN RAISE EXCEPTION 'CANTIDAD_INVALIDA'; END IF;
  IF p_precio IS NOT NULL AND p_precio_unidades IS NULL THEN RAISE EXCEPTION 'PRECIO_SIN_EMPAQUE'; END IF;
  IF v_el < v_c.created_at THEN RAISE EXCEPTION 'CONTADO_ANTES_DEL_CONTEO'; END IF;
  IF p_zona_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM conteo_zonas WHERE id = p_zona_id AND conteo_id = p_conteo_id) THEN RAISE EXCEPTION 'ZONA_DE_OTRO_CONTEO'; END IF;
  IF p_ubicacion_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sucursal_ubicaciones WHERE id = p_ubicacion_id AND branch_id = v_c.branch_id) THEN RAISE EXCEPTION 'UBICACION_DE_OTRA_SUCURSAL'; END IF;

  IF v_item IS NOT NULL THEN
    SELECT erp_product_id INTO v_prod FROM conteo_inventario_items WHERE id = v_item AND conteo_id = p_conteo_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'ITEM_NO_ENCONTRADO'; END IF;
  END IF;
  -- Uno a la vez por producto y conteo: dos teléfonos no crean el mismo lote dos veces.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_conteo_id::text || ':' || v_prod, 0));

  -- El área de vencidos sólo donde el conteo la tiene. En las demás se cuenta en
  -- su renglón normal, marcado: así no sale una diferencia que no existe.
  v_area := coalesce(p_vencidos, false) AND EXISTS (SELECT 1 FROM conteo_inventario_items x WHERE x.conteo_id = p_conteo_id AND x.is_vencidos AND NOT x.es_agregado_manual);
  IF v_item IS NULL THEN
    SELECT i.id INTO v_item FROM conteo_inventario_items i
     WHERE i.conteo_id = p_conteo_id AND i.erp_product_id = v_prod AND i.is_vencidos = v_area
       AND i.grupo_key = conteo_grupo_key(v_prod, p_presentacion)
       AND (v_c.modo = 'SIMPLE' OR (lote_normal(i.lote) = lote_normal(p_lote) AND i.fecha_vencimiento IS NOT DISTINCT FROM p_vence))
     ORDER BY i.es_agregado_manual, i.id LIMIT 1;
    IF v_item IS NULL THEN
      v_item := (agregar_item_conteo(p_conteo_id, v_prod, p_presentacion, p_lote, p_vence, v_area)->>'id')::uuid;
    END IF;
  END IF;

  SELECT * INTO v_i FROM conteo_inventario_items WHERE id = v_item FOR UPDATE;
  v_antes := v_i.fisico_cantidad;
  -- Lo que ya estaba escrito sin anotaciones (la pantalla anterior) no se pierde.
  IF v_antes > 0 AND NOT EXISTS (SELECT 1 FROM conteo_anotaciones WHERE item_id = v_item) THEN
    INSERT INTO conteo_anotaciones (clave, conteo_id, item_id, cantidad, contado_por, contado_el)
    VALUES (gen_random_uuid(), p_conteo_id, v_item, v_antes, v_i.contado_por, coalesce(v_i.contado_at, v_el));
  END IF;

  INSERT INTO conteo_anotaciones (clave, conteo_id, item_id, zona_id, ubicacion_id, cantidad, precio_impreso, precio_unidades, vencido, contado_por, contado_el)
  VALUES (p_clave, p_conteo_id, v_item, p_zona_id, p_ubicacion_id, p_cantidad, p_precio, CASE WHEN p_precio IS NOT NULL THEN p_precio_unidades END,
    NOT v_i.is_vencidos AND (coalesce(p_vencidos, false) OR coalesce(v_i.fecha_vencimiento < date_trunc('month', now() AT TIME ZONE 'America/El_Salvador')::date, false)), v_yo, v_el)
  ON CONFLICT (clave) DO NOTHING RETURNING * INTO v_a;
  IF v_a.id IS NULL THEN
    SELECT * INTO v_a FROM conteo_anotaciones WHERE clave = p_clave;
    RETURN jsonb_build_object('id', v_a.id, 'item_id', v_a.item_id, 'repetida', true);
  END IF;
  -- Lo contado antes de terminar la zona que llega tarde no la vuelve a abrir.
  UPDATE conteo_zonas SET estado = 'CONTANDO', terminada_por = NULL, terminada_at = NULL
   WHERE id = p_zona_id AND (estado = 'PENDIENTE' OR (estado = 'LISTA' AND v_el > terminada_at));
  INSERT INTO conteo_zona_personas (zona_id, employee_id) SELECT p_zona_id, v_yo WHERE p_zona_id IS NOT NULL AND v_yo IS NOT NULL ON CONFLICT DO NOTHING;

  -- Lo que esta captura corrige, en la misma operación. Si lo corregido todavía
  -- no llegó (sigue en el teléfono), su clave queda usada y anulada: si llega
  -- después, no suma.
  FOR r IN SELECT nullif(x->>'id', '')::bigint id, nullif(x->>'clave', '')::uuid clave FROM jsonb_array_elements(coalesce(p_reemplaza, '[]'::jsonb)) x LOOP
    CONTINUE WHEN r.clave = p_clave;
    v_vieja := NULL;
    SELECT * INTO v_vieja FROM conteo_anotaciones WHERE conteo_id = p_conteo_id AND (id = r.id OR clave = r.clave) FOR UPDATE;
    IF v_vieja.id IS NULL THEN
      IF r.clave IS NULL THEN RAISE EXCEPTION 'ANOTACION_NO_ENCONTRADA'; END IF;
      INSERT INTO conteo_anotaciones (clave, conteo_id, item_id, zona_id, cantidad, contado_por, contado_el, anulada_por, anulada_at)
      VALUES (r.clave, p_conteo_id, v_item, p_zona_id, 0, v_yo, v_el, v_yo, now()) ON CONFLICT (clave) DO NOTHING;
      -- Entró justo ahora desde otra petición: se repite y la encuentra.
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'SE_CRUZO'; END IF;
    ELSIF v_vieja.anulada_at IS NULL THEN
      IF v_vieja.contado_por IS DISTINCT FROM v_yo AND NOT conteo_puede_dirigir(v_c) THEN RAISE EXCEPTION 'ANOTACION_AJENA'; END IF;
      UPDATE conteo_anotaciones SET anulada_por = v_yo, anulada_at = now() WHERE id = v_vieja.id;
      IF v_vieja.item_id <> v_item THEN
        PERFORM 1 FROM conteo_inventario_items WHERE id = v_vieja.item_id FOR UPDATE;
        PERFORM conteo_rehacer_item(v_vieja.item_id);
        INSERT INTO conteo_inventario_item_history (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
        SELECT id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, 'Anotación corregida', v_yo, CASE WHEN fisico_cantidad IS NULL THEN 'BORRADO' ELSE 'EDICION' END
          FROM conteo_inventario_items WHERE id = v_vieja.item_id;
      END IF;
    END IF;
  END LOOP;
  PERFORM conteo_rehacer_item(v_item);

  SELECT * INTO v_i FROM conteo_inventario_items WHERE id = v_item;
  INSERT INTO conteo_inventario_item_history (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
  VALUES (v_item, v_i.fisico_cantidad, v_i.sistema_cantidad, v_i.diferencia, v_i.estado_item, v_i.nota, v_yo, CASE WHEN v_antes IS NULL THEN 'CAPTURA' ELSE 'EDICION' END);
  -- A ciegas: quien cuenta no recibe lo que dice el sistema.
  RETURN jsonb_build_object('id', v_a.id, 'item_id', v_item, 'repetida', false, 'total', v_i.fisico_cantidad);
END $$;

-- Corregir = anular y anotar de nuevo.
CREATE FUNCTION public.conteo_anular_anotacion(p_id bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_a conteo_anotaciones; v_c conteos_inventario; v_i conteo_inventario_items; v_yo uuid := auth_employee_id();
BEGIN
  SELECT * INTO v_a FROM conteo_anotaciones WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ANOTACION_NO_ENCONTRADA'; END IF;
  SELECT * INTO v_c FROM conteos_inventario WHERE id = v_a.conteo_id FOR KEY SHARE;
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_edit'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND v_c.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  IF v_c.status NOT IN ('BORRADOR','EN_PROGRESO') THEN RAISE EXCEPTION 'CONTEO_CERRADO_NO_EDITABLE'; END IF;
  -- Lo de otra persona sólo lo corrige quien dirige el conteo.
  IF v_a.contado_por IS DISTINCT FROM v_yo AND NOT conteo_puede_dirigir(v_c) THEN RAISE EXCEPTION 'ANOTACION_AJENA'; END IF;
  PERFORM 1 FROM conteo_inventario_items WHERE id = v_a.item_id FOR UPDATE;
  UPDATE conteo_anotaciones SET anulada_por = v_yo, anulada_at = now() WHERE id = p_id AND anulada_at IS NULL;
  IF FOUND THEN
    PERFORM conteo_rehacer_item(v_a.item_id);
    SELECT * INTO v_i FROM conteo_inventario_items WHERE id = v_a.item_id;
    INSERT INTO conteo_inventario_item_history (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
    VALUES (v_i.id, v_i.fisico_cantidad, v_i.sistema_cantidad, v_i.diferencia, v_i.estado_item, 'Anotación anulada', v_yo, CASE WHEN v_i.fisico_cantidad IS NULL THEN 'BORRADO' ELSE 'EDICION' END);
  END IF;
  RETURN jsonb_build_object('item_id', v_a.item_id, 'total', (SELECT fisico_cantidad FROM conteo_inventario_items WHERE id = v_a.item_id));
END $$;

REVOKE EXECUTE ON FUNCTION public.conteo_traslados_por_leer(bigint, integer[], timestamptz, timestamptz), public.conteo_movimientos(bigint, integer, text, timestamptz, timestamptz), public.conteo_leido_hasta(bigint), public.conteo_asentar(uuid, integer),
  public.conteo_rehacer_item(uuid, boolean), public.conteo_puede_dirigir(public.conteos_inventario) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.conteo_anotar(uuid, uuid, integer, timestamptz, uuid, integer, text, text, date, boolean, bigint, bigint, numeric, integer, timestamptz, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.conteo_anular_anotacion(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_anotar(uuid, uuid, integer, timestamptz, uuid, integer, text, text, date, boolean, bigint, bigint, numeric, integer, timestamptz, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.conteo_anular_anotacion(bigint) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
