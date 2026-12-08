SET lock_timeout = '5s';

-- Paso 2 del plan de presentaciones, viñetas y precios (docs/PLAN-PRESENTACIONES-VINETAS-Y-PRECIOS-2026-12-07.md).
-- El lote es del portal: nace aquí con su vencimiento, su viñeta y su costo.
-- Mientras el ERP siga siendo donde se vende, la existencia por lote y sucursal
-- se copia de `inventory` y el kardex se arma una vez al día comparando cierres
-- contra compras y ventas. Lo que ninguna de las dos explica (traslados del ERP,
-- que no traen lote, y ajustes) queda en «traslado_o_ajuste».
-- «GENERICO» del ERP es el «lote inicial» (INICIAL) de cada producto.

CREATE OR REPLACE FUNCTION public.lote_normal(p text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN upper(btrim(coalesce(p, ''))) IN ('', 'GENERICO') THEN 'INICIAL'
              ELSE upper(btrim(p)) END
$$;
REVOKE EXECUTE ON FUNCTION public.lote_normal(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lote_normal(text) TO authenticated, service_role;

CREATE TABLE public.lotes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id integer NOT NULL REFERENCES public.products(id),
  lote text NOT NULL,
  origen text NOT NULL CHECK (origen IN ('laboratorio', 'inicial', 'interno')),
  vence date,
  vineta numeric,             -- precio impreso del empaque
  vineta_id_prp bigint,       -- presentación a la que pertenece esa viñeta
  vineta_unidades numeric,    -- unidades de ese empaque
  vineta_confirmada boolean NOT NULL DEFAULT false, -- true sólo si viene de la carga de la compra
  costo_unidad numeric,
  costo_confirmado boolean NOT NULL DEFAULT false,
  proveedor_nombre text,
  proveedor_nit text,
  compra_registro_id bigint REFERENCES public.compra_registro(id),
  primera_entrada date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, lote)
);
CREATE INDEX lotes_compra_registro_idx ON public.lotes(compra_registro_id) WHERE compra_registro_id IS NOT NULL;
ALTER TABLE public.lotes ENABLE ROW LEVEL SECURITY;
CREATE POLICY lotes_select ON public.lotes FOR SELECT TO authenticated USING (true);

CREATE TABLE public.lote_existencias (
  lote_id bigint NOT NULL REFERENCES public.lotes(id),
  erp_sucursal_id smallint NOT NULL,
  vencidos boolean NOT NULL DEFAULT false,
  existencia integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lote_id, erp_sucursal_id, vencidos)
);
ALTER TABLE public.lote_existencias ENABLE ROW LEVEL SECURITY;
CREATE POLICY lote_existencias_select ON public.lote_existencias FOR SELECT TO authenticated USING (true);

CREATE TABLE public.lote_kardex (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fecha date NOT NULL,
  lote_id bigint NOT NULL REFERENCES public.lotes(id),
  erp_sucursal_id smallint NOT NULL,
  vencidos boolean NOT NULL DEFAULT false,
  tipo text NOT NULL CHECK (tipo IN ('inicial', 'compra', 'venta', 'traslado_o_ajuste')),
  unidades integer NOT NULL,          -- con signo: entra +, sale -
  existencia_despues integer NOT NULL,
  costo_unidad numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lote_id, erp_sucursal_id, vencidos, fecha, tipo)
);
CREATE INDEX lote_kardex_fecha_idx ON public.lote_kardex(fecha);
ALTER TABLE public.lote_kardex ENABLE ROW LEVEL SECURITY;
CREATE POLICY lote_kardex_select ON public.lote_kardex FOR SELECT TO authenticated USING (true);
-- Historial de negocio: no se purga.

-- ── Lotes y existencia al día (cada 5 minutos, mientras corre la copia del inventario) ──
CREATE OR REPLACE FUNCTION public.lotes_al_dia()
RETURNS json LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE
  v_nuevos int; v_datos int; v_exist int; v_ceros int;
BEGIN
  -- 1. Lotes nuevos que aparecen en la existencia.
  INSERT INTO lotes (product_id, lote, origen, vence)
  SELECT i.erp_product_id, lote_normal(i.lote),
         CASE WHEN lote_normal(i.lote) = 'INICIAL' THEN 'inicial' ELSE 'laboratorio' END,
         CASE WHEN lote_normal(i.lote) = 'INICIAL' THEN NULL ELSE min(i.fecha_vencimiento) END
  FROM inventory i
  WHERE i.cantidad <> 0
  GROUP BY i.erp_product_id, lote_normal(i.lote)
  ON CONFLICT (product_id, lote) DO NOTHING;
  GET DIAGNOSTICS v_nuevos = ROW_COUNT;

  -- 2. Viñeta, costo y proveedor desde la carga de la compra (lote del renglón o
  --    cada lote de `lotes`). La última carga de ese lote manda.
  WITH cr AS (
    SELECT DISTINCT ON (c.erp_product_id, lote_normal(l.lote))
           c.id, c.erp_product_id, lote_normal(l.lote) lote, l.vence,
           c.vineta, nullif(c.id_presentacion, '')::bigint id_prp, c.unidades_por_presentacion,
           c.costo_unidad, c.proveedor_nombre, c.proveedor_nit, c.fecha_documento
    FROM compra_registro c
    CROSS JOIN LATERAL (
      SELECT x->>'lote' lote, nullif(x->>'vence', '')::date vence FROM jsonb_array_elements(coalesce(c.lotes, '[]')) x
      UNION ALL SELECT c.lote, c.vence WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
    ) l
    WHERE l.lote IS NOT NULL AND lote_normal(l.lote) <> 'INICIAL' AND c.erp_product_id IS NOT NULL
      AND c.id_presentacion ~ '^\d+$'
    ORDER BY c.erp_product_id, lote_normal(l.lote), c.fecha_documento DESC, c.id DESC
  )
  UPDATE lotes t SET
    vineta = cr.vineta, vineta_id_prp = cr.id_prp, vineta_unidades = cr.unidades_por_presentacion,
    vineta_confirmada = cr.vineta IS NOT NULL,
    costo_unidad = cr.costo_unidad, costo_confirmado = cr.costo_unidad IS NOT NULL,
    proveedor_nombre = cr.proveedor_nombre, proveedor_nit = cr.proveedor_nit,
    compra_registro_id = cr.id, primera_entrada = coalesce(t.primera_entrada, cr.fecha_documento),
    vence = coalesce(t.vence, cr.vence), updated_at = now()
  FROM cr
  WHERE t.product_id = cr.erp_product_id AND t.lote = cr.lote
    AND t.compra_registro_id IS DISTINCT FROM cr.id;
  GET DIAGNOSTICS v_datos = ROW_COUNT;

  -- 3. Lo que no tiene carga: viñeta y costo de la presentación base visible
  --    (por confirmar). Sólo se llena lo vacío.
  WITH base AS (
    SELECT DISTINCT ON (pp.product_id) pp.product_id, pp.id_prp, pp.unidades, pp.precios[1] vineta,
           pp.costo / nullif(pp.unidades, 0) costo_u
    FROM producto_presentaciones pp
    WHERE NOT pp.oculta AND pp.en_sistema AND pp.unidades > 0
    ORDER BY pp.product_id, pp.unidades, pp.id_prp
  )
  UPDATE lotes t SET
    vineta = coalesce(t.vineta, b.vineta), vineta_id_prp = coalesce(t.vineta_id_prp, b.id_prp),
    vineta_unidades = coalesce(t.vineta_unidades, b.unidades),
    costo_unidad = coalesce(t.costo_unidad, b.costo_u), updated_at = now()
  FROM base b
  WHERE t.product_id = b.product_id AND t.compra_registro_id IS NULL
    AND (t.vineta IS NULL OR t.costo_unidad IS NULL);

  -- 4. Existencia por lote y sucursal: sólo lo que cambió.
  WITH inv AS (
    SELECT l.id lote_id, i.erp_sucursal_id, coalesce(i.is_vencidos, false) vencidos, sum(i.cantidad)::int existencia
    FROM inventory i JOIN lotes l ON l.product_id = i.erp_product_id AND l.lote = lote_normal(i.lote)
    GROUP BY 1, 2, 3
  )
  INSERT INTO lote_existencias AS e (lote_id, erp_sucursal_id, vencidos, existencia)
  SELECT * FROM inv
  ON CONFLICT (lote_id, erp_sucursal_id, vencidos) DO UPDATE
    SET existencia = EXCLUDED.existencia, updated_at = now()
    WHERE e.existencia IS DISTINCT FROM EXCLUDED.existencia;
  GET DIAGNOSTICS v_exist = ROW_COUNT;

  -- 5. Lo que ya no está en la existencia queda en 0 (nunca se borra).
  UPDATE lote_existencias e SET existencia = 0, updated_at = now()
  WHERE e.existencia <> 0 AND NOT EXISTS (
    SELECT 1 FROM inventory i JOIN lotes l ON l.product_id = i.erp_product_id AND l.lote = lote_normal(i.lote)
    WHERE l.id = e.lote_id AND i.erp_sucursal_id = e.erp_sucursal_id AND coalesce(i.is_vencidos, false) = e.vencidos);
  GET DIAGNOSTICS v_ceros = ROW_COUNT;

  RETURN json_build_object('nuevos', v_nuevos, 'con_compra', v_datos, 'existencias', v_exist, 'a_cero', v_ceros);
END $$;
REVOKE EXECUTE ON FUNCTION public.lotes_al_dia() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lotes_al_dia() TO service_role;

-- ── Kardex del día: cierre contra apertura, compras y ventas ──
CREATE OR REPLACE FUNCTION public.lotes_cierre_del_dia(p_fecha date DEFAULT NULL)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE
  v_fecha date := coalesce(p_fecha, (now() AT TIME ZONE 'America/El_Salvador')::date - 1);
  v_primero boolean;
  v_filas int;
BEGIN
  IF EXISTS (SELECT 1 FROM lote_kardex WHERE fecha >= v_fecha) THEN
    RETURN json_build_object('fecha', v_fecha, 'hecho', false, 'motivo', 'ese día ya está cerrado');
  END IF;
  PERFORM lotes_al_dia();
  v_primero := NOT EXISTS (SELECT 1 FROM lote_kardex);

  IF v_primero THEN
    INSERT INTO lote_kardex (fecha, lote_id, erp_sucursal_id, vencidos, tipo, unidades, existencia_despues, costo_unidad)
    SELECT v_fecha, e.lote_id, e.erp_sucursal_id, e.vencidos, 'inicial', e.existencia, e.existencia, l.costo_unidad
    FROM lote_existencias e JOIN lotes l ON l.id = e.lote_id
    WHERE e.existencia <> 0;
    GET DIAGNOSTICS v_filas = ROW_COUNT;
    RETURN json_build_object('fecha', v_fecha, 'hecho', true, 'inicial', v_filas);
  END IF;

  WITH apertura AS (
    SELECT DISTINCT ON (lote_id, erp_sucursal_id, vencidos) lote_id, erp_sucursal_id, vencidos, existencia_despues ex
    FROM lote_kardex ORDER BY lote_id, erp_sucursal_id, vencidos, fecha DESC, id DESC
  ),
  compras AS (
    SELECT l.id lote_id, m.erp_sucursal_id::smallint erp_sucursal_id, false vencidos,
           sum(it.cantidad)::int u, sum(it.cantidad * it.precio_unitario) / nullif(sum(it.cantidad), 0) costo
    FROM purchase_receipt_items it
    JOIN purchase_receipts p ON p.id = it.receipt_id AND p.fecha = v_fecha
    JOIN erp_sucursal_map m ON m.erp_sucursal_id = p.erp_sucursal_id
    JOIN lotes l ON l.product_id = it.erp_product_id AND l.lote = lote_normal(it.lote)
    GROUP BY 1, 2
  ),
  ventas AS (
    SELECT l.id lote_id, m.erp_sucursal_id::smallint erp_sucursal_id, false vencidos,
           -sum(it.cantidad * coalesce(it.factor_unidades, 1))::int u,
           sum(it.cantidad * coalesce(it.factor_unidades, 1) * it.costo_unitario) / nullif(sum(it.cantidad * coalesce(it.factor_unidades, 1)), 0) costo
    FROM sales_invoices s
    JOIN sales_invoice_items it ON it.invoice_id = s.id
    JOIN erp_sucursal_map m ON m.branch_id = s.branch_id
    JOIN lotes l ON l.product_id = it.erp_product_id AND l.lote = lote_normal(it.lote)
    WHERE s.fecha = v_fecha AND venta_valida(s.estado)
    GROUP BY 1, 2
  ),
  claves AS (
    SELECT lote_id, erp_sucursal_id, vencidos FROM apertura WHERE ex <> 0
    UNION SELECT lote_id, erp_sucursal_id, vencidos FROM lote_existencias WHERE existencia <> 0
    UNION SELECT lote_id, erp_sucursal_id, vencidos FROM compras
    UNION SELECT lote_id, erp_sucursal_id, vencidos FROM ventas
  ),
  cuenta AS (
    SELECT k.*, coalesce(a.ex, 0) ap, coalesce(c.u, 0) cu, c.costo cc, coalesce(v.u, 0) vu, v.costo vc,
           coalesce(e.existencia, 0) ci, l.costo_unidad lc
    FROM claves k
    JOIN lotes l ON l.id = k.lote_id
    LEFT JOIN apertura a USING (lote_id, erp_sucursal_id, vencidos)
    LEFT JOIN compras c USING (lote_id, erp_sucursal_id, vencidos)
    LEFT JOIN ventas v USING (lote_id, erp_sucursal_id, vencidos)
    LEFT JOIN lote_existencias e USING (lote_id, erp_sucursal_id, vencidos)
  ),
  filas AS (
    SELECT lote_id, erp_sucursal_id, vencidos, 'compra' tipo, cu u, ap + cu despues, cc costo FROM cuenta WHERE cu <> 0
    UNION ALL
    SELECT lote_id, erp_sucursal_id, vencidos, 'venta', vu, ap + cu + vu, vc FROM cuenta WHERE vu <> 0
    UNION ALL
    SELECT lote_id, erp_sucursal_id, vencidos, 'traslado_o_ajuste', ci - (ap + cu + vu), ci, lc
    FROM cuenta WHERE ci - (ap + cu + vu) <> 0
  )
  INSERT INTO lote_kardex (fecha, lote_id, erp_sucursal_id, vencidos, tipo, unidades, existencia_despues, costo_unidad)
  SELECT v_fecha, lote_id, erp_sucursal_id, vencidos, tipo, u, despues, costo FROM filas;
  GET DIAGNOSTICS v_filas = ROW_COUNT;
  RETURN json_build_object('fecha', v_fecha, 'hecho', true, 'movimientos', v_filas);
END $$;
REVOKE EXECUTE ON FUNCTION public.lotes_cierre_del_dia(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lotes_cierre_del_dia(date) TO service_role;
