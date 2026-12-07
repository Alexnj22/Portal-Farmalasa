SET lock_timeout = '5s';

-- calculate_stock_params — revisar sólo lo necesario (2026-12-07).
--
-- Partió de la definición VIVA (pg_get_functiondef del 2026-12-07). Cambios, y
-- por qué (medido sobre el recálculo del 1-dic-2026: 2,309 auto-aplicados y
-- 1,228 a revisión, de los que sólo 563 eran revisión real):
--
--  1. Regla de despacho de Bodega. Un MÁX que no llega al 40% del paquete de la
--     regla nunca se despacha (get_pedido_preview redondea a 0). Si el producto
--     vendió en los últimos 90 días, el MÁX sube solo al mínimo despachable
--     (ceil(0.4 × paquete)), con el mismo MÍN proporcional que «Aceptar
--     sugerencia» (sugerenciaParaLaRegla, src/utils/minmaxTabla.js). Si no
--     vende, va a revisión. Eran 330 de los 1,228; y de los revisados a mano,
--     119 se habían aceptado con un máximo que nunca llega.
--  2. Mismo despacho: si el MÁX nuevo y el vigente dan los mismos paquetes de la
--     regla, el pedido no cambia y se aplica solo (150).
--  3. Ajuste aprobado por solicitud: se respeta mientras la venta del periodo no
--     se mueva más de 40% (y al menos 5 unidades) contra la venta que tenía al
--     pedirse (minmax_change_requests.current_sales_6m). Si se movió, revisión
--     (83). Decisión del usuario: «solo si hay un cambio de venta».
--  4. Velocidad por días CON existencia (inventory_daily, desde el 1-sep-2026):
--     piso 30 días y tope 1.5× la velocidad de siempre. Sólo para productos que
--     ya existían al empezar la foto y tuvieron existencia algún día.
--  5. Freno de quiebre del auto-aplicar: una baja se frena si la sala está
--     vacía ahora o pasó más del 20% de los días en cero (antes: un solo día
--     — la mitad de los pares).
--  6. Promoción: durante una campaña del producto en esa sala, o hasta 30 días
--     después de terminada, el auto-aplicar nunca SUBE el número.
--  7. 'drafted' devuelve lo que de verdad quedó pendiente (antes contaba todo lo
--     escrito, y la notificación decía «10,360 requieren revisión»).
--
-- La fórmula no cambia: MIN = floor(v × reorder), MAX = ceil(v × cycle_days).
-- Probado en el entorno de pruebas el 2026-12-07 (regla, campaña, solicitud con
-- y sin cambio de venta) contra la corrida de la versión anterior.

CREATE OR REPLACE FUNCTION public.calculate_stock_params(p_erp_sucursal_id integer DEFAULT NULL::integer, p_erp_product_ids integer[] DEFAULT NULL::integer[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  cfg             public.stock_config%ROWTYPE;
  v_from          date;
  v_now           timestamptz := NOW();
  v_count         integer := 0;
  v_auto_applied  integer := 0;
  v_sparse_reset  integer := 0;
  v_pendientes    integer := 0;
  v_lock          public.module_locks%ROWTYPE;
  v_retirados     integer[];
  v_retirados_limpios integer := 0;
BEGIN
  -- Candado de mantenimiento: aplica INCLUSO a service_role.
  IF public.auth_module_locked(ARRAY['minmax','pedidos']) THEN
    SELECT * INTO v_lock
    FROM public.module_locks
    WHERE module_key = ANY(ARRAY['minmax','pedidos'])
      AND expires_at > now()
    ORDER BY locked_at
    LIMIT 1;

    IF (SELECT auth.role()) IS NOT DISTINCT FROM 'service_role' THEN
      RETURN jsonb_build_object(
        'ok',              false,
        'skipped',         true,
        'reason',          'module_locked',
        'locked_by',       v_lock.locked_by_name,
        'locked_module',   v_lock.module_key,
        'erp_sucursal_id', p_erp_sucursal_id
      );
    END IF;

    RAISE EXCEPTION 'MODULE_LOCKED: % esta en mantenimiento por % — no se puede recalcular',
      v_lock.module_key, v_lock.locked_by_name;
  END IF;

  IF (SELECT auth.role()) IS DISTINCT FROM 'service_role' AND NOT auth_can_edit_any(ARRAY['minmax']) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: se requiere permiso de edición en Min/Max';
  END IF;

  IF (SELECT auth.role()) IS DISTINCT FROM 'service_role'
     AND NOT (SELECT public.auth_can_edit_scope_all(ARRAY['minmax']))
     AND p_erp_sucursal_id IS DISTINCT FROM (SELECT public.auth_employee_erp_sucursal_id()) THEN
    RAISE EXCEPTION 'BRANCH_SCOPE_DENIED: tu permiso es solo para tu sucursal';
  END IF;

  IF p_erp_sucursal_id = 6 THEN
    RETURN jsonb_build_object(
      'ok',      false,
      'skipped', true,
      'reason',  'bodega_not_calculated_here — su MIN/MAX real viene de trg_bodega_draft_sync (SUM de sucursales), no de este cálculo independiente'
    );
  END IF;

  SET LOCAL work_mem = '128MB';
  SELECT * INTO cfg FROM public.stock_config WHERE id = 1;

  -- «Retirado de la red» (pedido del usuario, 2026-11-04): un producto que una
  -- PERSONA dejó en 0/0 en TODAS las salas no se recalcula — queda en 0/0.
  SELECT array_agg(erp_product_id) INTO v_retirados
  FROM (
    SELECT sp.erp_product_id
    FROM product_stock_params sp
    JOIN erp_sucursal_map m ON m.erp_sucursal_id = sp.erp_sucursal_id AND m.es_bodega = false
    WHERE sp.manual_at IS NOT NULL
      AND COALESCE(sp.min_units, 0) = 0
      AND COALESCE(sp.max_units, 0) = 0
    GROUP BY sp.erp_product_id
    HAVING count(DISTINCT sp.erp_sucursal_id)
         = (SELECT count(*) FROM erp_sucursal_map WHERE es_bodega = false)
  ) r;
  v_retirados := COALESCE(v_retirados, '{}');

  UPDATE product_stock_params
  SET draft_min = NULL, draft_max = NULL,
      draft_abc_class = NULL, draft_demand_variability = NULL, draft_cv = NULL,
      draft_velocity = NULL, draft_velocity_30d = NULL,
      draft_units_sold = NULL, draft_revenue = NULL, draft_data_days = NULL,
      draft_calculated_at = NULL, draft_status = 'none',
      calc_min = NULL, calc_max = NULL,
      updated_at = v_now
  WHERE erp_product_id = ANY(v_retirados)
    AND erp_sucursal_id != 6
    AND (p_erp_sucursal_id IS NULL OR erp_sucursal_id = p_erp_sucursal_id)
    AND (p_erp_product_ids IS NULL OR erp_product_id = ANY(p_erp_product_ids))
    AND (draft_status IS DISTINCT FROM 'none' OR calc_min IS NOT NULL OR calc_max IS NOT NULL
         OR draft_min IS NOT NULL OR draft_max IS NOT NULL);
  GET DIAGNOSTICS v_retirados_limpios = ROW_COUNT;
  v_from := CURRENT_DATE - (cfg.analysis_days || ' days')::interval;

  -- Saltar sucursal si tiene borradores pendientes de revisión manual (sólo el
  -- botón manual; el cron del día 1 recalcula SIEMPRE — decisión 2026-09-22).
  IF p_erp_sucursal_id IS NOT NULL
     AND (SELECT auth.role()) IS DISTINCT FROM 'service_role' THEN
    PERFORM 1 FROM product_stock_params sp
    WHERE sp.erp_sucursal_id = p_erp_sucursal_id
      AND sp.draft_status = 'pending'
      AND sp.is_hidden IS NOT TRUE
      AND EXISTS (SELECT 1 FROM products p WHERE p.id = sp.erp_product_id AND p.activo)
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok',               false,
        'skipped',          true,
        'reason',           'branch_has_pending_drafts',
        'erp_sucursal_id',  p_erp_sucursal_id
      );
    END IF;
  END IF;

  WITH regla AS MATERIALIZED (
    -- El paquete de la regla de despacho: factor de la presentación × múltiplo.
    -- Mismo cruce que pref_factor de get_pedido_preview.
    SELECT DISTINCT ON (dr.erp_product_id)
           dr.erp_product_id, (pp.factor * COALESCE(dr.dispatch_multiplo, 1))::numeric AS paquete
    FROM dispatch_rules dr
    JOIN product_precios pp ON pp.product_id = dr.erp_product_id
                           AND pp.id_presentacion = dr.dispatch_id_presentacion
    WHERE dr.dispatch_id_presentacion IS NOT NULL AND pp.factor > 0
    ORDER BY dr.erp_product_id, pp.activo DESC
  ),
  branch_map AS (
    SELECT branch_id AS bid, erp_sucursal_id AS esid
    FROM erp_sucursal_map
    WHERE es_bodega = false
  ),
  ajustes AS (
    SELECT erp_product_id, erp_sucursal_id, manual_motivo, manual_at,
           min_units AS manual_min_vigente, max_units AS manual_max_vigente,
           manual_cliente_unidades, manual_cliente_dias
    FROM product_stock_params
    WHERE manual_motivo IS NOT NULL
      AND erp_sucursal_id != 6
      AND (p_erp_sucursal_id IS NULL OR erp_sucursal_id = p_erp_sucursal_id)
  ),
  lineas AS MATERIALIZED (
    SELECT
      bm.esid                                     AS erp_sucursal_id,
      ii.erp_product_id,
      inv.fecha,
      ii.cantidad::numeric * ii.factor_unidades   AS u,
      ii.total_linea                              AS rev
    FROM sales_invoice_items ii
    JOIN sales_invoices inv ON inv.id = ii.invoice_id
    JOIN branch_map bm      ON bm.bid = inv.branch_id
    LEFT JOIN ajustes anr ON anr.erp_product_id  = ii.erp_product_id
                         AND anr.erp_sucursal_id = bm.esid
                         AND anr.manual_motivo   = 'ya_no_rota'
    WHERE inv.fecha         >= v_from
      AND (anr.manual_at IS NULL OR inv.fecha >= anr.manual_at::date)
      AND public.venta_valida(inv.estado)
      AND ii.erp_product_id IS NOT NULL
      AND ii.cantidad        > 0
      AND (p_erp_sucursal_id IS NULL OR bm.esid = p_erp_sucursal_id)
      AND NOT EXISTS (
        SELECT 1 FROM products p
        JOIN laboratorios l ON l.id = p.laboratorio_id
        WHERE p.id = ii.erp_product_id AND l.ocultar_en_minmax = true
      )
  ),
  linea_tipica AS (
    SELECT erp_sucursal_id, erp_product_id,
           PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY u) AS mediana
    FROM lineas
    GROUP BY 1, 2
  ),
  -- Mayoreo fuera: una venta 15× la normal de ese producto en esa sala no
  -- describe la demanda del mostrador (caso DICLOFENACO Salud 3, 26-ago-2026).
  daily AS MATERIALIZED (
    SELECT
      l.erp_sucursal_id,
      l.erp_product_id,
      l.fecha,
      SUM(l.u)   AS units,
      SUM(l.rev) AS rev
    FROM lineas l
    JOIN linea_tipica lt ON lt.erp_sucursal_id = l.erp_sucursal_id
                        AND lt.erp_product_id  = l.erp_product_id
    WHERE l.u < GREATEST(lt.mediana * 15, lt.mediana + 1)
    GROUP BY 1, 2, 3
  ),
  daily_p95 AS (
    SELECT
      erp_sucursal_id,
      erp_product_id,
      PERCENTILE_CONT(cfg.outlier_percentile::float / 100.0)
          WITHIN GROUP (ORDER BY units) AS cap
    FROM daily
    GROUP BY erp_sucursal_id, erp_product_id
  ),
  stats_raw AS (
    SELECT
      d.erp_sucursal_id,
      d.erp_product_id,
      SUM(d.units)::integer                                       AS sold_period,
      SUM(d.rev)                                                  AS rev_period,
      SUM(LEAST(d.units, p.cap))::numeric                         AS units_w,
      SUM(LEAST(d.units, p.cap) * LEAST(d.units, p.cap))::numeric AS units_w_sq,
      SUM(CASE WHEN d.fecha >= CURRENT_DATE - 30 THEN d.units ELSE 0 END)::numeric AS units_30d,
      LEAST(cfg.analysis_days,
            GREATEST(30, (CURRENT_DATE - GREATEST(LEAST(pv.primera, MIN(d.fecha)), v_from))::int + 1)) AS data_days,
      LEAST(pv.primera, MIN(d.fecha))                             AS primera,
      COUNT(DISTINCT d.fecha)                                     AS dias
    FROM daily d
    JOIN daily_p95 p ON p.erp_sucursal_id = d.erp_sucursal_id
                    AND p.erp_product_id  = d.erp_product_id
    LEFT JOIN public.mv_primera_venta_producto pv
                       ON pv.erp_sucursal_id = d.erp_sucursal_id
                      AND pv.erp_product_id  = d.erp_product_id
    GROUP BY d.erp_sucursal_id, d.erp_product_id, pv.primera
    HAVING COUNT(DISTINCT d.fecha) >= 1
  ),
  -- (4) Días que la foto diaria mira por sala, y días con existencia por par.
  -- Un día en cero es la AUSENCIA de la fila: la foto sólo guarda lo que hay.
  foto_sala AS MATERIALIZED (
    SELECT id.erp_sucursal_id AS esid, count(DISTINCT id.fecha) AS dias, min(id.fecha) AS desde
    FROM public.inventory_daily id
    WHERE id.fecha >= v_from
      AND (p_erp_sucursal_id IS NULL OR id.erp_sucursal_id = p_erp_sucursal_id)
    GROUP BY 1
  ),
  foto_par AS MATERIALIZED (
    SELECT id.erp_sucursal_id AS esid, id.erp_product_id AS pid, count(DISTINCT id.fecha) AS dias
    FROM public.inventory_daily id
    WHERE id.fecha >= v_from
      AND id.unidades > 0
      AND (p_erp_sucursal_id IS NULL OR id.erp_sucursal_id = p_erp_sucursal_id)
    GROUP BY 1, 2
  ),
  stats AS (
    SELECT
      sr.erp_sucursal_id, sr.erp_product_id, sold_period, rev_period, data_days, sr.dias,
      CASE WHEN acf.manual_cliente_unidades > 0 AND acf.manual_cliente_dias > 0
           THEN acf.manual_cliente_unidades::numeric / acf.manual_cliente_dias
           -- (4) Los días en cero no son días sin demanda. Sólo si el producto
           -- ya existía cuando empezó la foto (si no, sus días previos no son
           -- quiebre) y tuvo existencia algún día (si nunca hubo, no es un
           -- quiebre que corregir sino un producto que no llega). Piso 30 días
           -- y tope 1.5×: sin topes, un solo día con existencia y una venta
           -- grande proponía 840 contra 33 (medido el 2026-09-22).
           WHEN fp.dias > 0 AND sr.primera <= fs.desde
           THEN LEAST(1.5 * units_w / data_days,
                      units_w / GREATEST(30, data_days - GREATEST(0, fs.dias - fp.dias)))
           ELSE units_w / data_days END   AS velocity,
      units_30d / 30        AS velocity_30d,
      ROUND((
        SQRT(GREATEST(0, units_w_sq / data_days - POWER(units_w / data_days, 2)))
        / NULLIF(units_w / data_days, 0) * 100
      )::numeric, 1) AS cv
    FROM stats_raw sr
    LEFT JOIN ajustes acf ON acf.erp_product_id  = sr.erp_product_id
                         AND acf.erp_sucursal_id = sr.erp_sucursal_id
                         AND acf.manual_motivo   = 'cliente_fijo'
    LEFT JOIN foto_sala fs ON fs.esid = sr.erp_sucursal_id
    LEFT JOIN foto_par  fp ON fp.esid = sr.erp_sucursal_id AND fp.pid = sr.erp_product_id
  ),
  ranked AS (
    SELECT *,
      PERCENT_RANK() OVER (PARTITION BY erp_sucursal_id ORDER BY cv) AS cv_pctile,
      SUM(rev_period) OVER (
        PARTITION BY erp_sucursal_id
        ORDER BY rev_period DESC
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      )                                                    AS cum_rev,
      SUM(rev_period) OVER (PARTITION BY erp_sucursal_id) AS tot_rev
    FROM stats
    WHERE dias >= 3
  ),
  lead_times AS MATERIALIZED (
    SELECT erp_product_id, erp_sucursal_id, lead_time_days
    FROM product_stock_params
    WHERE lead_time_days IS NOT NULL AND erp_sucursal_id != 6
  ),
  classified AS (
    SELECT r.*,
      CASE
        WHEN r.tot_rev = 0                                               THEN 'D'
        WHEN (r.cum_rev - r.rev_period) / r.tot_rev < cfg.abc_a_pct/100 THEN 'A'
        WHEN (r.cum_rev - r.rev_period) / r.tot_rev < cfg.abc_b_pct/100 THEN 'B'
        ELSE                                                                  'C'
      END AS abc,
      CASE
        WHEN r.cv_pctile <= cfg.xyz_x_percentile / 100.0 THEN 'X'
        WHEN r.cv_pctile <= cfg.xyz_y_percentile / 100.0 THEN 'Y'
        ELSE                               'Z'
      END AS xyz,
      COALESCE(lt.lead_time_days,
        CASE
          WHEN r.cv_pctile <= cfg.xyz_x_percentile / 100.0 THEN cfg.reorder_x_days + cfg.buffer_x_days
          WHEN r.cv_pctile <= cfg.xyz_y_percentile / 100.0 THEN cfg.reorder_y_days + cfg.buffer_y_days
          ELSE                               cfg.reorder_z_days + cfg.buffer_z_days
        END
      ) AS effective_lead_days
    FROM ranked r
    LEFT JOIN lead_times lt ON lt.erp_product_id = r.erp_product_id
                            AND lt.erp_sucursal_id = r.erp_sucursal_id
  ),
  with_min AS (
    SELECT c.*,
      GREATEST(
        FLOOR(velocity * effective_lead_days)::int,
        CASE WHEN CEIL(velocity * cfg.cycle_days)::int > 1 THEN 1 ELSE 0 END,
        COALESCE(alb.manual_min_vigente, 0)
      ) AS computed_min,
      COALESCE(alb.manual_max_vigente, 0) AS piso_max
    FROM classified c
    LEFT JOIN ajustes alb ON alb.erp_product_id  = c.erp_product_id
                         AND alb.erp_sucursal_id = c.erp_sucursal_id
                         AND alb.manual_motivo   = 'lo_buscan'
  ),
  par_base AS (
    SELECT w.*,
      GREATEST(CEIL(velocity * cfg.cycle_days)::int, computed_min + 1, 1, piso_max) AS max_base,
      GREATEST(CEIL(velocity * cfg.cycle_days)::int, computed_min + 1, 1)           AS calc_max_base,
      pr.paquete,
      EXISTS (SELECT 1 FROM product_last_sale pls
               WHERE pls.erp_product_id  = w.erp_product_id
                 AND pls.erp_sucursal_id = w.erp_sucursal_id
                 AND pls.last_sale_date >= CURRENT_DATE - 90) AS vende
    FROM with_min w
    LEFT JOIN regla pr ON pr.erp_product_id = w.erp_product_id
  ),
  -- (1) El MÁX que no alcanza el 40% del paquete nunca se despacha. Si vende,
  -- sube al mínimo despachable, y el MÍN conserva la proporción del par
  -- (misma cuenta que sugerenciaParaLaRegla); MÍN 0 sólo admite MÁX 0 o 1.
  par AS (
    SELECT pb.*,
      CASE WHEN pb.ajusta_regla THEN pb.max_regla ELSE pb.max_base END AS max_final,
      CASE WHEN pb.ajusta_regla THEN
        GREATEST(
          CASE WHEN pb.max_regla > 1 THEN 1 ELSE 0 END,
          LEAST(pb.max_regla - 1,
                ROUND(pb.max_regla * pb.computed_min::numeric / NULLIF(pb.max_base, 0))::int))
      ELSE pb.computed_min END AS min_final,
      CASE WHEN pb.ajusta_regla THEN pb.max_regla ELSE pb.calc_max_base END AS calc_max_final
    FROM (
      SELECT x.*,
        CEIL(0.4 * x.paquete)::int AS max_regla,
        (x.paquete IS NOT NULL AND x.vende
         AND (FLOOR((x.max_base)::numeric / x.paquete) + CASE WHEN MOD((x.max_base)::numeric, x.paquete) >= 0.4 * x.paquete THEN 1 ELSE 0 END) = 0) AS ajusta_regla
      FROM par_base x
    ) pb
  ),
  main_upsert AS (
    INSERT INTO product_stock_params (
      erp_product_id, erp_sucursal_id,
      draft_abc_class, draft_velocity, draft_velocity_30d, draft_cv, draft_demand_variability,
      draft_min, draft_max,
      calc_min, calc_max,
      draft_units_sold, draft_revenue, draft_data_days,
      draft_calculated_at, draft_status,
      updated_at
    )
    SELECT
      erp_product_id, erp_sucursal_id,
      abc,
      ROUND(velocity::numeric, 6),
      ROUND(velocity_30d::numeric, 6),
      cv, xyz,
      min_final,
      max_final,
      min_final,
      calc_max_final,
      sold_period, rev_period, data_days,
      v_now, 'pending',
      v_now
    FROM par
    WHERE (p_erp_product_ids IS NULL OR erp_product_id = ANY(p_erp_product_ids))
      AND NOT (erp_product_id = ANY(v_retirados))
    ON CONFLICT (erp_product_id, erp_sucursal_id) DO UPDATE SET
      abc_class                  = EXCLUDED.draft_abc_class,
      daily_velocity              = EXCLUDED.draft_velocity,
      velocity_30d                 = EXCLUDED.draft_velocity_30d,
      cv                           = EXCLUDED.draft_cv,
      demand_variability            = EXCLUDED.draft_demand_variability,
      units_sold_6m                 = EXCLUDED.draft_units_sold,
      revenue_6m                    = EXCLUDED.draft_revenue,
      calculated_at                 = EXCLUDED.draft_calculated_at,
      draft_abc_class            = EXCLUDED.draft_abc_class,
      draft_velocity             = EXCLUDED.draft_velocity,
      draft_velocity_30d         = EXCLUDED.draft_velocity_30d,
      draft_cv                   = EXCLUDED.draft_cv,
      draft_demand_variability   = EXCLUDED.draft_demand_variability,
      draft_min                  = EXCLUDED.draft_min,
      draft_max                  = EXCLUDED.draft_max,
      calc_min                   = EXCLUDED.calc_min,
      calc_max                   = EXCLUDED.calc_max,
      draft_units_sold           = EXCLUDED.draft_units_sold,
      draft_revenue              = EXCLUDED.draft_revenue,
      draft_data_days            = EXCLUDED.draft_data_days,
      draft_calculated_at        = EXCLUDED.draft_calculated_at,
      draft_status               = CASE
        WHEN product_stock_params.min_units IS NOT NULL
         AND product_stock_params.min_units IS NOT DISTINCT FROM EXCLUDED.draft_min
         AND product_stock_params.max_units IS NOT DISTINCT FROM EXCLUDED.draft_max
        THEN 'none'
        -- (3) Ajuste aprobado por solicitud: manda mientras la venta no cambie.
        WHEN product_stock_params.ajuste_solicitud_id IS NOT NULL
         AND EXISTS (
               SELECT 1 FROM minmax_change_requests mcr
                WHERE mcr.id = product_stock_params.ajuste_solicitud_id
                  AND mcr.current_sales_6m IS NOT NULL
                  AND ABS(EXCLUDED.draft_units_sold - mcr.current_sales_6m)
                      <= GREATEST(0.4 * mcr.current_sales_6m, 5))
        THEN 'none'
        ELSE 'pending'
      END,
      updated_at                 = EXCLUDED.updated_at
    WHERE product_stock_params.is_hidden IS NOT TRUE
    RETURNING erp_product_id
  ),
  sparse_upsert AS (
    INSERT INTO product_stock_params (
      erp_product_id, erp_sucursal_id,
      draft_abc_class, draft_velocity, draft_velocity_30d, draft_cv, draft_demand_variability,
      draft_min, draft_max,
      calc_min, calc_max,
      draft_units_sold, draft_revenue, draft_data_days,
      draft_calculated_at, draft_status,
      updated_at
    )
    SELECT
      erp_product_id, erp_sucursal_id,
      NULL,
      ROUND(velocity::numeric, 6),
      ROUND(velocity_30d::numeric, 6),
      NULL, NULL,
      NULL, NULL,
      NULL, NULL,
      sold_period, rev_period, data_days,
      v_now, 'sparse_data',
      v_now
    FROM stats
    WHERE dias BETWEEN 1 AND 2
      AND (p_erp_product_ids IS NULL OR erp_product_id = ANY(p_erp_product_ids))
      AND NOT (erp_product_id = ANY(v_retirados))
    ON CONFLICT (erp_product_id, erp_sucursal_id) DO UPDATE SET
      draft_abc_class            = NULL,
      draft_velocity             = EXCLUDED.draft_velocity,
      draft_velocity_30d         = EXCLUDED.draft_velocity_30d,
      draft_cv                   = NULL,
      draft_demand_variability   = NULL,
      draft_min                  = NULL,
      draft_max                  = NULL,
      calc_min                   = NULL,
      calc_max                   = NULL,
      draft_units_sold           = EXCLUDED.draft_units_sold,
      draft_revenue              = EXCLUDED.draft_revenue,
      draft_data_days            = EXCLUDED.draft_data_days,
      draft_calculated_at        = EXCLUDED.draft_calculated_at,
      draft_status               = 'sparse_data',
      updated_at                 = EXCLUDED.updated_at
    WHERE product_stock_params.is_hidden IS NOT TRUE
    RETURNING erp_product_id
  )
  SELECT COUNT(*) INTO v_count
  FROM (
    SELECT erp_product_id FROM main_upsert
    UNION ALL
    SELECT erp_product_id FROM sparse_upsert
  ) combined;

  -- F2.5: los sparse_data que este recalculo NO volvio a escribir ya no tienen
  -- ni una venta en la ventana: dejan de ser "datos escasos".
  UPDATE product_stock_params
  SET draft_status             = 'none',
      draft_abc_class          = NULL,
      draft_velocity           = NULL,
      draft_velocity_30d       = NULL,
      draft_cv                 = NULL,
      draft_demand_variability = NULL,
      draft_units_sold         = NULL,
      draft_revenue            = NULL,
      draft_data_days          = NULL,
      draft_min                = NULL,
      draft_max                = NULL,
      draft_calculated_at      = NULL,
      updated_at               = v_now
  WHERE draft_status = 'sparse_data'
    AND erp_sucursal_id != 6
    AND (p_erp_sucursal_id IS NULL OR erp_sucursal_id = p_erp_sucursal_id)
    AND (p_erp_product_ids IS NULL OR erp_product_id = ANY(p_erp_product_ids))
    AND (draft_calculated_at IS NULL OR draft_calculated_at < v_now);

  GET DIAGNOSTICS v_sparse_reset = ROW_COUNT;

  WITH regla AS MATERIALIZED (
    -- El paquete de la regla de despacho: factor de la presentación × múltiplo.
    -- Mismo cruce que pref_factor de get_pedido_preview.
    SELECT DISTINCT ON (dr.erp_product_id)
           dr.erp_product_id, (pp.factor * COALESCE(dr.dispatch_multiplo, 1))::numeric AS paquete
    FROM dispatch_rules dr
    JOIN product_precios pp ON pp.product_id = dr.erp_product_id
                           AND pp.id_presentacion = dr.dispatch_id_presentacion
    WHERE dr.dispatch_id_presentacion IS NOT NULL AND pp.factor > 0
    ORDER BY dr.erp_product_id, pp.activo DESC
  ),
  con_stock AS (
    SELECT erp_sucursal_id AS esid, erp_product_id AS pid
    FROM inventory
    WHERE is_vencidos = false
      AND cantidad > 0
      AND (p_erp_sucursal_id IS NULL OR erp_sucursal_id = p_erp_sucursal_id)
    GROUP BY 1, 2
  ),
  dias_foto_sala AS MATERIALIZED (
    SELECT id.erp_sucursal_id AS esid, count(DISTINCT id.fecha) AS dias
    FROM public.inventory_daily id
    WHERE id.fecha >= v_from
      AND (p_erp_sucursal_id IS NULL OR id.erp_sucursal_id = p_erp_sucursal_id)
    GROUP BY 1
  ),
  dias_con_stock AS MATERIALIZED (
    SELECT id.erp_sucursal_id AS esid, id.erp_product_id AS pid, count(DISTINCT id.fecha) AS dias
    FROM public.inventory_daily id
    WHERE id.fecha >= v_from
      AND id.unidades > 0
      AND (p_erp_sucursal_id IS NULL OR id.erp_sucursal_id = p_erp_sucursal_id)
    GROUP BY 1, 2
  ),
  -- (6) Campañas del producto en esa sala, vigentes o terminadas hace ≤30 días.
  en_campana AS MATERIALIZED (
    SELECT DISTINCT m.erp_sucursal_id AS esid, c.pid
    FROM (
      SELECT pr.erp_product_id AS pid, pr.inicio, pr.fin, NULL::bigint AS bid
      FROM promocion_renglon pr
      UNION ALL
      SELECT unnest(de.productos)::int, de.inicio, de.fin,
             CASE WHEN de.todas_las_salas THEN NULL ELSE de.branch_id END
      FROM descuentos_espejo de
      WHERE de.borrado_at IS NULL
    ) c
    JOIN erp_sucursal_map m ON m.es_bodega = false AND (c.bid IS NULL OR c.bid = m.branch_id)
    WHERE c.inicio <= CURRENT_DATE
      AND c.fin    >= CURRENT_DATE - 30
      AND (p_erp_sucursal_id IS NULL OR m.erp_sucursal_id = p_erp_sucursal_id)
  ),
  candidatos AS (
    SELECT psp.id, psp.erp_product_id, psp.erp_sucursal_id,
           psp.min_units, psp.max_units, psp.draft_min, psp.draft_max,
           pq.paquete,
           -- Paquetes de la regla que el pedido manda con la sala en cero: el
           -- mismo redondeo del 40% de get_pedido_preview. NULL sin regla.
           (FLOOR((psp.draft_max)::numeric / pq.paquete) + CASE WHEN MOD((psp.draft_max)::numeric, pq.paquete) >= 0.4 * pq.paquete THEN 1 ELSE 0 END) AS paq_nuevo,
           (FLOOR((psp.max_units)::numeric / pq.paquete) + CASE WHEN MOD((psp.max_units)::numeric, pq.paquete) >= 0.4 * pq.paquete THEN 1 ELSE 0 END) AS paq_vivo
    FROM product_stock_params psp
    LEFT JOIN regla pq ON pq.erp_product_id = psp.erp_product_id
    WHERE psp.draft_status = 'pending'
      AND psp.erp_sucursal_id != 6
      AND (p_erp_sucursal_id IS NULL OR psp.erp_sucursal_id = p_erp_sucursal_id)
      AND psp.is_hidden IS NOT TRUE
      AND (p_erp_product_ids IS NULL OR psp.erp_product_id = ANY(p_erp_product_ids))
      -- Frena la DECISIÓN de una persona: solicitud aprobada o motivo.
      AND psp.ajuste_solicitud_id IS NULL
      AND psp.manual_motivo IS NULL
      AND psp.min_units IS NOT NULL
      AND COALESCE(psp.max_units, 0) > 0
      AND COALESCE(psp.draft_max, 0) > 0
  ),
  aplicables AS (
    SELECT c.id
    FROM candidatos c
    WHERE (
        -- Puerta 1: cambio chico EN PROPORCIÓN.
        (    COALESCE(c.min_units, 0) > 0 AND COALESCE(c.draft_min, 0) > 0
         AND ABS(c.draft_min - c.min_units)::numeric / GREATEST(c.min_units, 1) <= 0.40
         AND ABS(c.draft_max - c.max_units)::numeric / GREATEST(c.max_units, 1) <= 0.40)
        -- Puerta 2: cambio chico EN DINERO (costo como get_inventory_cost_summary;
        -- sin costo conocido la puerta no se abre — falla segura).
        OR (     COALESCE(c.min_units, 0) > 0 AND COALESCE(c.draft_min, 0) > 0
             AND ABS(c.draft_max - c.max_units) <= 10
             AND ABS(c.draft_min - c.min_units) <= 10
             AND ABS(c.draft_max - c.max_units) * (
                   SELECT pp.costo / pp.factor::numeric
                     FROM product_precios pp
                    WHERE pp.product_id = c.erp_product_id
                      AND pp.activo AND pp.costo > 0 AND pp.factor > 0
                    ORDER BY pp.factor ASC
                    LIMIT 1
                 ) <= 50)
        -- (2) Puerta 3: con la regla de despacho, el pedido sale con los mismos
        -- paquetes — el cambio no mueve nada de lo que Bodega manda.
        OR (     c.paquete IS NOT NULL
             AND c.paq_nuevo > 0
             AND c.paq_nuevo = c.paq_vivo)
        -- (1) Puerta 4: el vigente nunca llegaba por la regla y el nuevo es el
        -- mínimo despachable (el cálculo ya exigió que el producto venda).
        OR (     c.paquete IS NOT NULL
             AND c.paq_vivo = 0
             AND c.draft_max = CEIL(0.4 * c.paquete)::int)
      )
      -- (1) Con regla, nunca se aplica solo un MÁX que no llega.
      AND NOT (c.paquete IS NOT NULL AND c.paq_nuevo = 0)
      -- (6) En campaña o recién terminada, nunca se SUBE solo.
      AND NOT (
            (c.draft_min > c.min_units OR c.draft_max > c.max_units)
        AND EXISTS (SELECT 1 FROM en_campana ec WHERE ec.esid = c.erp_sucursal_id AND ec.pid = c.erp_product_id)
      )
      -- (5) Una BAJA de algo que vende y estuvo en quiebre va a revisión: lo que
      -- falta no vende, y eso no dice que bajó la demanda. Quiebre = sin nada
      -- AHORA o más del 20% de los días de la foto en cero (antes bastaba un día:
      -- la mitad de los pares).
      AND NOT (
            (c.draft_min < c.min_units OR c.draft_max < c.max_units)
        AND (
             NOT EXISTS (
               SELECT 1 FROM con_stock cs
                WHERE cs.esid = c.erp_sucursal_id
                  AND cs.pid  = c.erp_product_id)
             OR COALESCE((SELECT dcs.dias FROM dias_con_stock dcs
                           WHERE dcs.esid = c.erp_sucursal_id
                             AND dcs.pid  = c.erp_product_id), 0)
                < 0.8 * COALESCE((SELECT dfs.dias FROM dias_foto_sala dfs
                                   WHERE dfs.esid = c.erp_sucursal_id), 0)
            )
        AND EXISTS (
              SELECT 1 FROM product_last_sale pls
               WHERE pls.erp_product_id  = c.erp_product_id
                 AND pls.erp_sucursal_id = c.erp_sucursal_id
                 AND pls.last_sale_date >= CURRENT_DATE - 90)
      )
  ),
  auto_apply AS (
    UPDATE product_stock_params psp
    SET
      abc_class                = psp.draft_abc_class,
      daily_velocity           = psp.draft_velocity,
      velocity_30d             = psp.draft_velocity_30d,
      cv                       = psp.draft_cv,
      demand_variability       = psp.draft_demand_variability,
      min_units                = psp.draft_min,
      max_units                = psp.draft_max,
      units_sold_6m            = psp.draft_units_sold,
      revenue_6m               = psp.draft_revenue,
      data_days                = psp.draft_data_days,
      calculated_at            = psp.draft_calculated_at,
      draft_min                = NULL,
      draft_max                = NULL,
      draft_abc_class          = NULL,
      draft_demand_variability = NULL,
      draft_cv                 = NULL,
      draft_velocity           = NULL,
      draft_velocity_30d       = NULL,
      draft_units_sold         = NULL,
      draft_revenue            = NULL,
      draft_data_days          = NULL,
      draft_calculated_at      = NULL,
      draft_status             = 'none',
      manual_at                = NULL,
      manual_por               = NULL,
      manual_nota              = NULL,
      published_at             = v_now,
      published_by             = 'auto',
      updated_at                = v_now
    FROM aplicables a
    WHERE psp.id = a.id
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_auto_applied FROM auto_apply;

  -- (7) Lo que de verdad quedó para una persona.
  SELECT count(*) INTO v_pendientes
  FROM product_stock_params
  WHERE draft_status = 'pending'
    AND erp_sucursal_id != 6
    AND is_hidden IS NOT TRUE
    AND draft_calculated_at = v_now
    AND (p_erp_sucursal_id IS NULL OR erp_sucursal_id = p_erp_sucursal_id)
    AND (p_erp_product_ids IS NULL OR erp_product_id = ANY(p_erp_product_ids));

  RETURN jsonb_build_object(
    'ok', true, 'rows', v_count,
    'auto_applied', v_auto_applied,
    'drafted', v_pendientes,
    'sparse_reset', v_sparse_reset,
    'retirados', cardinality(v_retirados),
    'retirados_limpios', v_retirados_limpios,
    'at', v_now
  );
END;
$function$;
