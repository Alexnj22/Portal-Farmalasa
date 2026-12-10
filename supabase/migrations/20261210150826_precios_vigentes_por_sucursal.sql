SET lock_timeout = '5s';
-- Paso 5 (3.x): el precio vigente por presentación y sucursal.
-- Regla del plan (PLAN-PRESENTACIONES-VINETAS-Y-PRECIOS §El modelo): el Regular
-- es la viñeta MÁS BAJA entre los lotes con existencia en esa sucursal; las
-- listas salen de la regla (producto gana a laboratorio) con el redondeo del
-- ERP; nunca se cobra por encima de la viñeta vigente. Un lote sin viñeta
-- confirmada cuenta con el Regular del catálogo (no se sabe cuál trae impresa).
-- Un lote bloqueado o vencido no cuenta. La viñeta de un lote sólo aplica a la
-- presentación del mismo tamaño (la del empaque); las demás quedan con su
-- precio de catálogo, topado por la viñeta proporcional cuando la hay.
-- Hoy la caja es la del ERP (un precio por presentación en toda la red, ver
-- precio_sigue_al_lote): esta función la leerá la caja propia. Mientras tanto
-- marca `cobra_de_mas` = el catálogo está por encima de la viñeta vigente.

-- Gemelo de `precioConDescuento` (supabase/functions/_shared/precios.ts):
-- al centavo y después hacia arriba al siguiente múltiplo de $0.05.
CREATE OR REPLACE FUNCTION public.precio_con_descuento(p_regular numeric, p_pct numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT ceil(round(round(p_regular * (1 - p_pct / 100), 2) * 100) / 5) * 5 / 100
$$;
REVOKE EXECUTE ON FUNCTION public.precio_con_descuento(numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.precio_con_descuento(numeric, numeric) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.precios_vigentes_json(p_erp_sucursal smallint, p_product_ids integer[] DEFAULT NULL)
RETURNS json LANGUAGE plpgsql STABLE
SET search_path = public, extensions AS $$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos', 'can_view'))
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH ex AS (
      SELECT e.lote_id, e.existencia
      FROM lote_existencias e JOIN lotes l ON l.id = e.lote_id
      WHERE e.erp_sucursal_id = p_erp_sucursal AND NOT e.vencidos AND e.existencia > 0 AND NOT l.en_generico
      UNION ALL
      SELECT c.lote_id, c.existencia
      FROM lote_existencias_calculadas c JOIN lotes l ON l.id = c.lote_id
      WHERE c.erp_sucursal_id = p_erp_sucursal AND c.existencia > 0 AND l.en_generico
    ),
    lo AS (
      SELECT l.product_id, l.id lote_id, l.lote, l.vence, ex.existencia,
             CASE WHEN l.vineta_confirmada AND l.vineta > 0 AND l.vineta_unidades > 0 THEN l.vineta END vineta,
             CASE WHEN l.vineta_confirmada AND l.vineta > 0 AND l.vineta_unidades > 0 THEN l.vineta_unidades END vineta_unidades
      FROM ex JOIN lotes l ON l.id = ex.lote_id
      WHERE l.bloqueado_at IS NULL
        AND (l.vence IS NULL OR l.vence >= current_date)
        AND (p_product_ids IS NULL OR l.product_id = ANY (p_product_ids))
    ),
    pres AS (
      SELECT pp.id_prp, pp.product_id, pp.descripcion, pp.unidades, pp.codigo, pp.precios
      FROM producto_presentaciones pp
      WHERE NOT pp.oculta AND pp.en_sistema AND pp.unidades > 0 AND coalesce(pp.precios[1], 0) > 0
        AND pp.product_id IN (SELECT DISTINCT product_id FROM lo)
    ),
    cand AS (
      -- Cada lote con existencia propone un Regular para cada presentación.
      SELECT pr.id_prp, lo.lote_id,
             CASE WHEN lo.vineta IS NULL THEN pr.precios[1]
                  WHEN lo.vineta_unidades = pr.unidades THEN lo.vineta
                  -- otro tamaño: el catálogo, topado por la viñeta proporcional
                  ELSE least(pr.precios[1], round(lo.vineta / lo.vineta_unidades * pr.unidades, 2)) END propuesto,
             lo.vineta IS NOT NULL AND lo.vineta_unidades = pr.unidades de_su_empaque
      FROM pres pr JOIN lo ON lo.product_id = pr.product_id
    ),
    vig AS (
      SELECT id_prp, round(min(propuesto), 2) regular, bool_or(de_su_empaque) hay_vineta
      FROM cand GROUP BY id_prp
    ),
    reg AS (
      SELECT pr.id_prp,
             coalesce(rp.descuento_1, rl.descuento_1) d1, coalesce(rp.vip, rl.vip) vip,
             coalesce(rp.clinica, rl.clinica) cli, coalesce(rp.mayoreo, rl.mayoreo) may,
             coalesce(rp.premium, rl.premium) pre
      FROM pres pr
      JOIN products p ON p.id = pr.product_id
      LEFT JOIN precio_reglas rp ON rp.product_id = pr.product_id
      LEFT JOIN precio_reglas rl ON rl.laboratorio_id = p.laboratorio_id
    ),
    vinetas AS (
      SELECT pr.id_prp, json_agg(json_build_object('vineta', v.vineta, 'existencia', v.existencia) ORDER BY v.vineta) lista
      FROM pres pr
      JOIN LATERAL (SELECT lo.vineta, sum(lo.existencia)::int existencia FROM lo
                     WHERE lo.product_id = pr.product_id AND lo.vineta_unidades = pr.unidades
                     GROUP BY lo.vineta) v ON true
      GROUP BY pr.id_prp
    )
    SELECT coalesce(json_agg(json_build_object(
      'id_prp', pr.id_prp, 'product_id', pr.product_id, 'presentacion', pr.descripcion,
      'unidades', pr.unidades, 'codigo', pr.codigo,
      'regular_catalogo', pr.precios[1], 'regular', v.regular,
      'cobra_de_mas', pr.precios[1] > v.regular,
      'origen', CASE WHEN v.hay_vineta THEN 'lote' ELSE 'catalogo' END,
      'vinetas', coalesce(vn.lista, '[]'::json),
      'precios', json_build_object(
        'vineta', v.regular,
        'descuento_1', least(v.regular, CASE WHEN r.d1 IS NOT NULL THEN round(precio_con_descuento(v.regular, r.d1), 2) ELSE pr.precios[2] END),
        'vip',         least(v.regular, CASE WHEN r.vip IS NOT NULL THEN round(precio_con_descuento(v.regular, r.vip), 2) ELSE pr.precios[3] END),
        'clinica',     least(v.regular, CASE WHEN r.cli IS NOT NULL THEN round(precio_con_descuento(v.regular, r.cli), 2) ELSE pr.precios[4] END),
        'mayoreo',     least(v.regular, CASE WHEN r.may IS NOT NULL THEN round(precio_con_descuento(v.regular, r.may), 2) ELSE pr.precios[5] END),
        'premium',     least(v.regular, CASE WHEN r.pre IS NOT NULL THEN round(precio_con_descuento(v.regular, r.pre), 2) ELSE pr.precios[6] END),
        'precio_7',    least(v.regular, pr.precios[7]))
    ) ORDER BY pr.product_id, pr.unidades), '[]'::json)
    FROM pres pr
    JOIN vig v ON v.id_prp = pr.id_prp
    JOIN reg r ON r.id_prp = pr.id_prp
    LEFT JOIN vinetas vn ON vn.id_prp = pr.id_prp
  );
END $$;
REVOKE EXECUTE ON FUNCTION public.precios_vigentes_json(smallint, integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.precios_vigentes_json(smallint, integer[]) TO authenticated, service_role;
