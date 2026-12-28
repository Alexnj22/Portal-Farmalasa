-- Lo que lee la pantalla de Mín/Máx y los borradores que salen del histórico.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.minmax_salas_extra()
 RETURNS json LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(json_agg(json_build_object(
           'erp', m.erp_sucursal_id, 'branch_id', m.branch_id, 'nombre', h.nombre,
           'por_agregar', (SELECT coalesce(json_agg(x.product_id ORDER BY x.product_id), '[]'::json) FROM public.historico_minmax x
                            WHERE x.branch_id = m.branch_id AND x.origen = 'referencia' AND x.product_id IS NOT NULL)) ORDER BY m.erp_sucursal_id), '[]'::json)
    FROM public.erp_sucursal_map m
    JOIN public.branches b ON b.id = m.branch_id AND b.oculta
    JOIN public.historico_sucursal h ON h.branch_id = m.branch_id
   WHERE NOT m.en_pedidos
     AND public.puede_ver_reportes_privados() AND public.auth_no_bloqueado()
     AND EXISTS (SELECT 1 FROM public.product_stock_params p WHERE p.erp_sucursal_id = m.erp_sucursal_id);
$function$;
REVOKE EXECUTE ON FUNCTION public.minmax_salas_extra() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.minmax_salas_extra() TO authenticated, service_role;

-- Los borradores de Mín/Máx que salen del histórico. Sin `p_productos` los carga
-- todos; con ellos pone al día sólo ésos, y sólo si ya se cargaron. No toca lo
-- publicado, lo corregido a mano ni lo oculto.
CREATE OR REPLACE FUNCTION public.minmax_borradores_del_historico(p_productos integer[] DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_erp integer; v_branch bigint; v_n integer; r json;
BEGIN
  SELECT count(*), min(m.erp_sucursal_id), min(m.branch_id) INTO v_n, v_erp, v_branch
    FROM historico_sucursal h JOIN erp_sucursal_map m ON m.branch_id = h.branch_id JOIN branches b ON b.id = h.branch_id
   WHERE NOT m.en_pedidos AND b.oculta;
  IF v_n <> 1 THEN
    IF p_productos IS NULL THEN RAISE EXCEPTION 'Tiene que haber una sola sucursal fuera de pedidos con histórico'; END IF;
    RETURN NULL;
  END IF;
  IF p_productos IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_stock_params WHERE erp_sucursal_id = v_erp) THEN RETURN NULL; END IF;

  CREATE TEMP TABLE IF NOT EXISTS _mm_borradores (product_id int, origen text, sin_numero boolean, ajusta boolean, n_min int, f_max int,
    velocidad numeric, unidades int, venta numeric, dias int, abc text) ON COMMIT DROP;
  DELETE FROM pg_temp._mm_borradores WHERE true;
  INSERT INTO pg_temp._mm_borradores
  SELECT z.product_id, z.origen, z.mx IS NULL, z.ajusta, z.n_min, z.f_max, round(z.velocidad::numeric, 6), round(z.unidades)::int, z.venta, z.dias, z.abc FROM (
  WITH regla AS (
    SELECT DISTINCT ON (dr.erp_product_id) dr.erp_product_id, (pp.factor * coalesce(dr.dispatch_multiplo, 1))::numeric AS paquete
      FROM dispatch_rules dr JOIN product_precios pp ON pp.product_id = dr.erp_product_id AND pp.id_presentacion = dr.dispatch_id_presentacion
     WHERE dr.dispatch_id_presentacion IS NOT NULL AND pp.factor > 0 ORDER BY dr.erp_product_id, pp.activo DESC
  ), base AS (
    SELECT h.product_id, h.origen, h.velocidad, h.unidades, h.venta, h.dias, r.paquete, h.max_corregido IS NOT NULL AS a_mano,
           coalesce(h.min_corregido, h.min_calc) AS mn, coalesce(h.max_corregido, h.max_calc) AS mx
      FROM historico_minmax h 
      JOIN products p ON p.id = h.product_id AND p.activo
      LEFT JOIN laboratorios l ON l.id = p.laboratorio_id
      LEFT JOIN regla r ON r.erp_product_id = h.product_id
     WHERE h.branch_id = v_branch AND l.ocultar_en_minmax IS NOT TRUE
  ), sube AS (
    -- La cuenta del recálculo, para todos los que tienen número: el MÁX que no llega al 40% del paquete sube al
    -- mínimo que se despacha y el MÍN conserva la proporción. Lo corregido a mano no se mueve.
    SELECT b.*, ceil(0.4 * paquete)::int AS regla,
           coalesce(NOT a_mano AND paquete IS NOT NULL AND mx > 0
             AND floor(mx / paquete) + CASE WHEN mod(mx::numeric, paquete) >= 0.4 * paquete THEN 1 ELSE 0 END = 0, false) AS ajusta
      FROM base b
  ), par AS (
    SELECT s.*, CASE WHEN ajusta THEN regla ELSE mx END AS n_max,
           CASE WHEN ajusta THEN greatest(CASE WHEN regla > 1 THEN 1 ELSE 0 END, least(regla - 1, round(regla * mn::numeric / nullif(mx, 0))::int)) ELSE mn END AS n_min0
      FROM sube s
  ), limpio AS (
    -- MÍN 0 sólo admite MÁX 0 o 1, y el MÁX va siempre por encima del MÍN.
    SELECT p.*, CASE WHEN n_max IS NOT NULL THEN greatest(n_min0, CASE WHEN n_max > 1 THEN 1 ELSE 0 END) END AS n_min FROM par p
  ), acum AS (
    SELECT l.*, sum(venta) FILTER (WHERE mx IS NOT NULL) OVER (ORDER BY mx IS NULL, venta DESC, product_id) AS cum,
           sum(venta) FILTER (WHERE mx IS NOT NULL) OVER () AS tot FROM limpio l
  )
  SELECT a.*, CASE WHEN n_min >= 1 THEN greatest(n_max, n_min + 1) ELSE n_max END AS f_max,
         CASE WHEN mx IS NULL THEN NULL WHEN coalesce(tot, 0) = 0 THEN 'D' WHEN (cum - venta) / tot < c.abc_a_pct / 100 THEN 'A'
              WHEN (cum - venta) / tot < c.abc_b_pct / 100 THEN 'B' ELSE 'C' END AS abc
    FROM acum a CROSS JOIN (SELECT abc_a_pct::numeric, abc_b_pct::numeric FROM stock_config WHERE id = 1) c
  ) z WHERE p_productos IS NULL OR z.product_id = ANY (p_productos);

  -- Un producto que dejó el histórico: su borrador se va si nadie lo tocó.
  IF p_productos IS NOT NULL THEN
    DELETE FROM product_stock_params p
     WHERE p.erp_sucursal_id = v_erp AND p.erp_product_id = ANY (p_productos)
       AND NOT EXISTS (SELECT 1 FROM pg_temp._mm_borradores b WHERE b.product_id = p.erp_product_id)
       AND p.published_at IS NULL AND p.max_units IS NULL AND p.manual_at IS NULL AND NOT p.is_hidden AND p.draft_status IN ('pending', 'sparse_data')
       AND (p.draft_min, p.draft_max) IS NOT DISTINCT FROM (p.calc_min, p.calc_max);
  END IF;

  -- Sin número: vendieron muy poco. Van como «sin datos suficientes», igual que en las otras.
  INSERT INTO product_stock_params AS p (erp_product_id, erp_sucursal_id, draft_status, draft_min, draft_max, calc_min, calc_max, draft_velocity,
                                         draft_units_sold, draft_revenue, draft_data_days, draft_abc_class, draft_calculated_at)
  SELECT b.product_id, v_erp, CASE WHEN b.sin_numero THEN 'sparse_data' ELSE 'pending' END, b.n_min, b.f_max, b.n_min, b.f_max, b.velocidad,
         b.unidades, b.venta, b.dias, b.abc, now()
    FROM pg_temp._mm_borradores b
  ON CONFLICT (erp_product_id, erp_sucursal_id) DO UPDATE SET
    draft_status = EXCLUDED.draft_status, draft_min = EXCLUDED.draft_min, draft_max = EXCLUDED.draft_max, calc_min = EXCLUDED.calc_min, calc_max = EXCLUDED.calc_max,
    draft_velocity = EXCLUDED.draft_velocity, draft_units_sold = EXCLUDED.draft_units_sold, draft_revenue = EXCLUDED.draft_revenue,
    draft_data_days = EXCLUDED.draft_data_days, draft_abc_class = EXCLUDED.draft_abc_class, draft_calculated_at = now(), updated_at = now()
  WHERE p_productos IS NOT NULL
    AND p.published_at IS NULL AND p.max_units IS NULL AND p.manual_at IS NULL AND NOT p.is_hidden AND p.draft_status IN ('pending', 'sparse_data')
    AND (p.draft_min, p.draft_max) IS NOT DISTINCT FROM (p.calc_min, p.calc_max)
    AND (p.draft_status, p.draft_min, p.draft_max, p.draft_velocity, p.draft_units_sold, p.draft_revenue, p.draft_data_days)
        IS DISTINCT FROM (EXCLUDED.draft_status, EXCLUDED.draft_min, EXCLUDED.draft_max, EXCLUDED.draft_velocity, EXCLUDED.draft_units_sold, EXCLUDED.draft_revenue, EXCLUDED.draft_data_days);
  SELECT json_build_object('erp', v_erp, 'borradores', count(*) FILTER (WHERE NOT sin_numero), 'sin_numero', count(*) FILTER (WHERE sin_numero),
           'por_agregar', count(*) FILTER (WHERE origen = 'referencia'), 'subidos_al_minimo_despachable', count(*) FILTER (WHERE ajusta))
    INTO r FROM pg_temp._mm_borradores;
  RETURN r;
END $function$;
REVOKE EXECUTE ON FUNCTION public.minmax_borradores_del_historico(integer[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.minmax_borradores_del_historico(integer[]) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_historico_minmax_a_borradores()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_ids integer[];
BEGIN
  IF TG_OP = 'INSERT' THEN SELECT array_agg(DISTINCT product_id) INTO v_ids FROM nuevas WHERE product_id IS NOT NULL;
  ELSIF TG_OP = 'DELETE' THEN SELECT array_agg(DISTINCT product_id) INTO v_ids FROM viejas WHERE product_id IS NOT NULL;
  ELSE SELECT array_agg(DISTINCT x) INTO v_ids FROM (SELECT product_id FROM nuevas UNION SELECT product_id FROM viejas) q(x) WHERE x IS NOT NULL;
  END IF;
  IF v_ids IS NOT NULL THEN PERFORM public.minmax_borradores_del_historico(v_ids); END IF;
  RETURN NULL;
END $function$;
REVOKE EXECUTE ON FUNCTION public.trg_historico_minmax_a_borradores() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS a_borradores_ins ON public.historico_minmax;
CREATE TRIGGER a_borradores_ins AFTER INSERT ON public.historico_minmax REFERENCING NEW TABLE AS nuevas FOR EACH STATEMENT EXECUTE FUNCTION public.trg_historico_minmax_a_borradores();
DROP TRIGGER IF EXISTS a_borradores_upd ON public.historico_minmax;
CREATE TRIGGER a_borradores_upd AFTER UPDATE ON public.historico_minmax REFERENCING OLD TABLE AS viejas NEW TABLE AS nuevas FOR EACH STATEMENT EXECUTE FUNCTION public.trg_historico_minmax_a_borradores();
DROP TRIGGER IF EXISTS a_borradores_del ON public.historico_minmax;
CREATE TRIGGER a_borradores_del AFTER DELETE ON public.historico_minmax REFERENCING OLD TABLE AS viejas FOR EACH STATEMENT EXECUTE FUNCTION public.trg_historico_minmax_a_borradores();
