SET lock_timeout = '5s';

-- Una compra con unidades apartadas para el proveedor (2026-12-16): el renglón
-- queda `erroneo` ENTERO y el control de lotes lo ignoraba, también las unidades
-- buenas. Desde ahora esas cuentan: nace su lote (vencimiento, viñeta, costo) y
-- su entrada es lo comprado menos lo apartado. El inventario propio no cambia
-- de resultado: se evita contar dos veces.
CREATE OR REPLACE FUNCTION public.lotes_entradas_de_compras()
 RETURNS TABLE(registro_id bigint, product_id integer, lote text, vence date, k integer, lugar smallint, unidades numeric, reparto jsonb, cargado_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT * FROM (
  SELECT c.id, c.erp_product_id,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'E' || c.id || CASE WHEN l.n > 1 THEN '-' || l.k ELSE '' END
              ELSE lote_normal(l.lote) END,
         l.vence, l.k::int,
         coalesce((SELECT p.erp_sucursal_id FROM purchase_receipts p WHERE p.erp_purchase_id = c.erp_compra_id LIMIT 1), 6)::smallint,
         -- Menos lo apartado para el proveedor (con varios lotes, el de su lote).
         l.unidades - CASE WHEN c.tipo = 'erroneo' THEN coalesce((
             SELECT sum(e.unidades) FROM compra_renglon_erroneo e
              WHERE e.compra_carga_id = c.carga_id AND e.renglon = c.renglon AND e.estado <> 'deshecho'
                AND (l.n = 1 OR lote_normal(coalesce(e.numero_lote, '')) = lote_normal(l.lote))), 0) ELSE 0 END AS unidades,
         c.reparto, c.cargado_at
  FROM compra_registro c
  CROSS JOIN LATERAL (
    SELECT x->>'lote' lote, nullif(x->>'vence', '')::date vence, nullif(x->>'unidades', '')::numeric unidades, k, count(*) OVER () n
    FROM jsonb_array_elements(coalesce(c.lotes, '[]')) WITH ORDINALITY AS t(x, k)
    UNION ALL SELECT c.lote, c.vence, c.unidades, 1, 1 WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
  ) l
  WHERE (c.tipo IN ('producto', 'regalo')
         -- Con unidades apartadas para el proveedor: cuenta si quedaron buenas
         -- (sin filas de lo apartado da null: todavía no se sabe, no cuenta).
         OR (c.tipo = 'erroneo' AND c.unidades > (SELECT sum(CASE WHEN e.estado = 'deshecho' THEN 0 ELSE e.unidades END)
                                                    FROM compra_renglon_erroneo e
                                                   WHERE e.compra_carga_id = c.carga_id AND e.renglon = c.renglon))) AND c.uso = 'venta' AND c.erp_product_id IS NOT NULL
  ) z(registro_id, product_id, lote, vence, k, lugar, unidades, reparto, cargado_at)
  WHERE z.unidades IS NULL OR z.unidades > 0
$function$;

CREATE OR REPLACE FUNCTION public.lotes_de_compras(p_ids bigint[] DEFAULT NULL::bigint[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_n int; v_m int;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _lc (
    registro_id bigint, product_id int, lote text, origen text, vence date, vineta numeric,
    id_prp bigint, unidades_pres numeric, costo numeric, prov_nom text, prov_nit text, fecha date,
    precio_retenido numeric
  ) ON COMMIT DROP;
  TRUNCATE _lc;
  INSERT INTO _lc
  SELECT c.id, c.erp_product_id,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'E' || c.id || CASE WHEN l.n > 1 THEN '-' || l.k ELSE '' END
              ELSE lote_normal(l.lote) END,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'interno' ELSE 'laboratorio' END,
         l.vence, coalesce(l.vineta, c.vineta),
         CASE WHEN c.id_presentacion ~ '^\d+$' THEN c.id_presentacion::bigint END, c.unidades_por_presentacion,
         c.costo_unidad, c.proveedor_nombre, c.proveedor_nit, c.fecha_documento,
         -- Sólo retiene el lote que de verdad vale más que el precio que se quedó.
         CASE WHEN c.precio_retenido > 0 AND coalesce(l.vineta, c.vineta) > c.precio_retenido + 0.005 THEN c.precio_retenido END
  FROM compra_registro c
  CROSS JOIN LATERAL (
    SELECT x->>'lote' lote, nullif(x->>'vence', '')::date vence, nullif(x->>'vineta', '')::numeric vineta,
           k, count(*) OVER () n
    FROM jsonb_array_elements(coalesce(c.lotes, '[]')) WITH ORDINALITY AS t(x, k)
    UNION ALL
    SELECT c.lote, c.vence, NULL, 1, 1 WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
  ) l
  WHERE (c.tipo IN ('producto', 'regalo')
         -- Con unidades apartadas para el proveedor: cuenta si quedaron buenas
         -- (sin filas de lo apartado da null: todavía no se sabe, no cuenta).
         OR (c.tipo = 'erroneo' AND c.unidades > (SELECT sum(CASE WHEN e.estado = 'deshecho' THEN 0 ELSE e.unidades END)
                                                    FROM compra_renglon_erroneo e
                                                   WHERE e.compra_carga_id = c.carga_id AND e.renglon = c.renglon))) AND c.uso = 'venta' AND c.erp_product_id IS NOT NULL
    AND (p_ids IS NULL OR c.id = ANY (p_ids));

  -- Lotes nuevos con todos sus datos (los que ya existen se descartan antes
  -- del ON CONFLICT).
  INSERT INTO lotes (product_id, lote, origen, vence, vineta, vineta_id_prp, vineta_unidades, vineta_confirmada,
                     costo_unidad, costo_confirmado, proveedor_nombre, proveedor_nit, compra_registro_id, primera_entrada,
                     precio_retenido)
  SELECT DISTINCT ON (product_id, lote) product_id, lote, origen, vence, vineta, id_prp, unidades_pres, vineta IS NOT NULL,
         costo, costo IS NOT NULL, prov_nom, prov_nit, registro_id, fecha, precio_retenido
  FROM _lc c
  WHERE NOT EXISTS (SELECT 1 FROM lotes l WHERE l.product_id = c.product_id AND l.lote = c.lote)
  ORDER BY product_id, lote, fecha DESC, registro_id DESC
  ON CONFLICT (product_id, lote) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- Lotes que ya existían: la última compra de ese lote manda.
  UPDATE lotes t SET
    vineta = x.vineta, vineta_id_prp = x.id_prp, vineta_unidades = x.unidades_pres,
    vineta_confirmada = x.vineta IS NOT NULL,
    costo_unidad = x.costo, costo_confirmado = x.costo IS NOT NULL,
    proveedor_nombre = x.prov_nom, proveedor_nit = x.prov_nit,
    compra_registro_id = x.registro_id, primera_entrada = coalesce(t.primera_entrada, x.fecha),
    vence = coalesce(t.vence, x.vence), precio_retenido = x.precio_retenido, updated_at = now()
  FROM (SELECT DISTINCT ON (product_id, lote) * FROM _lc ORDER BY product_id, lote, fecha DESC, registro_id DESC) x
  WHERE t.product_id = x.product_id AND t.lote = x.lote
    AND t.compra_registro_id IS DISTINCT FROM x.registro_id
    AND (t.compra_registro_id IS NULL OR t.compra_registro_id < x.registro_id);
  GET DIAGNOSTICS v_m = ROW_COUNT;
  RETURN v_n + v_m;
END $function$;

-- El inventario propio: esas compras ya entran completas por `compra_erroneo`.
-- Se cambia sólo esa condición sobre la definición viva (20261216144648).
DO $mig$
DECLARE
  v_def text := pg_get_functiondef('public.inv_alimentar(boolean)'::regprocedure);
  v_de text := 'WHERE e.cargado_at >= v_desde AND e.unidades <> 0;';
  v_a text := 'WHERE e.cargado_at >= v_desde AND e.unidades <> 0
     -- Las que traen unidades apartadas entran completas más abajo (compra_erroneo).
     AND NOT EXISTS (SELECT 1 FROM compra_registro c WHERE c.id = e.registro_id AND c.tipo = ''erroneo'');';
BEGIN
  IF position('c.id = e.registro_id AND c.tipo = ''erroneo''' IN v_def) > 0 THEN RETURN; END IF;
  IF position(v_de IN v_def) = 0 THEN RAISE EXCEPTION 'inv_alimentar cambió: no está la condición esperada'; END IF;
  EXECUTE replace(v_def, v_de, v_a);
END $mig$;