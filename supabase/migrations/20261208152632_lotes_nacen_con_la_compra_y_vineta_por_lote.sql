SET lock_timeout = '5s';

-- Paso 3 del plan de presentaciones, viñetas y precios: el lote nace al
-- guardar la compra, no cuando aparece en la existencia.
--  · Cada lote lleva su viñeta (`lotes[].vineta` del registro, 2026-12-08); sin
--    ella, la del renglón.
--  · Producto que entra sin lote: lote INTERNO del portal, uno por entrada
--    («E<id del registro>», se muestra «Entrada <fecha> · viñeta $X»). Decisión
--    del usuario: vive sólo en el portal; al sistema de origen sigue entrando
--    como GENERICO.
--  · Nunca frena la carga: si algo falla, avisa y `lotes_al_dia` lo repite.

CREATE OR REPLACE FUNCTION public.lotes_de_compras(p_ids bigint[] DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE v_n int; v_m int;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _lc (
    registro_id bigint, product_id int, lote text, origen text, vence date, vineta numeric,
    id_prp bigint, unidades_pres numeric, costo numeric, prov_nom text, prov_nit text, fecha date
  ) ON COMMIT DROP;
  TRUNCATE _lc;
  INSERT INTO _lc
  SELECT c.id, c.erp_product_id,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'E' || c.id || CASE WHEN l.n > 1 THEN '-' || l.k ELSE '' END
              ELSE lote_normal(l.lote) END,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'interno' ELSE 'laboratorio' END,
         l.vence, coalesce(l.vineta, c.vineta),
         CASE WHEN c.id_presentacion ~ '^\d+$' THEN c.id_presentacion::bigint END, c.unidades_por_presentacion,
         c.costo_unidad, c.proveedor_nombre, c.proveedor_nit, c.fecha_documento
  FROM compra_registro c
  CROSS JOIN LATERAL (
    SELECT x->>'lote' lote, nullif(x->>'vence', '')::date vence, nullif(x->>'vineta', '')::numeric vineta,
           k, count(*) OVER () n
    FROM jsonb_array_elements(coalesce(c.lotes, '[]')) WITH ORDINALITY AS t(x, k)
    UNION ALL
    SELECT c.lote, c.vence, NULL, 1, 1 WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
  ) l
  WHERE c.tipo IN ('producto', 'regalo') AND c.uso = 'venta' AND c.erp_product_id IS NOT NULL
    AND (p_ids IS NULL OR c.id = ANY (p_ids));

  -- Lotes nuevos con todos sus datos.
  INSERT INTO lotes (product_id, lote, origen, vence, vineta, vineta_id_prp, vineta_unidades, vineta_confirmada,
                     costo_unidad, costo_confirmado, proveedor_nombre, proveedor_nit, compra_registro_id, primera_entrada)
  SELECT DISTINCT ON (product_id, lote) product_id, lote, origen, vence, vineta, id_prp, unidades_pres, vineta IS NOT NULL,
         costo, costo IS NOT NULL, prov_nom, prov_nit, registro_id, fecha
  FROM _lc ORDER BY product_id, lote, fecha DESC, registro_id DESC
  ON CONFLICT (product_id, lote) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- Lotes que ya existían: la última compra de ese lote manda.
  UPDATE lotes t SET
    vineta = x.vineta, vineta_id_prp = x.id_prp, vineta_unidades = x.unidades_pres,
    vineta_confirmada = x.vineta IS NOT NULL,
    costo_unidad = x.costo, costo_confirmado = x.costo IS NOT NULL,
    proveedor_nombre = x.prov_nom, proveedor_nit = x.prov_nit,
    compra_registro_id = x.registro_id, primera_entrada = coalesce(t.primera_entrada, x.fecha),
    vence = coalesce(t.vence, x.vence), updated_at = now()
  FROM (SELECT DISTINCT ON (product_id, lote) * FROM _lc ORDER BY product_id, lote, fecha DESC, registro_id DESC) x
  WHERE t.product_id = x.product_id AND t.lote = x.lote
    AND t.compra_registro_id IS DISTINCT FROM x.registro_id
    AND (t.compra_registro_id IS NULL OR t.compra_registro_id < x.registro_id);
  GET DIAGNOSTICS v_m = ROW_COUNT;
  RETURN v_n + v_m;
END $$;
REVOKE EXECUTE ON FUNCTION public.lotes_de_compras(bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lotes_de_compras(bigint[]) TO service_role;

CREATE OR REPLACE FUNCTION public.compra_registro_crea_lotes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
BEGIN
  BEGIN
    PERFORM lotes_de_compras((SELECT array_agg(id) FROM nuevas));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'lotes de la compra: %', SQLERRM;  -- la carga sigue; lotes_al_dia lo repite
  END;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public.compra_registro_crea_lotes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS compra_registro_crea_lotes ON public.compra_registro;
CREATE TRIGGER compra_registro_crea_lotes AFTER INSERT ON public.compra_registro
  REFERENCING NEW TABLE AS nuevas FOR EACH STATEMENT EXECUTE FUNCTION public.compra_registro_crea_lotes();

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

  -- 2. Viñeta (la de cada lote), costo y proveedor desde la carga de la compra;
  --    también nacen los lotes internos de lo que entró sin lote.
  v_datos := lotes_de_compras(NULL);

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

