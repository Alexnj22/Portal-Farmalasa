SET lock_timeout = '5s';

-- Velocidad (lista de la 3.0, punto 6, 2026-12-11): `mayoristas_rehacer_resumen`
-- (cron diario 02:50 SV) pasó su techo de gate:perf (1,886 MB contra 1,766).
-- Hace lo pendiente que dejó escrito su declaración: upsert de lo que cambió
-- en vez de borrar y reinsertar toda la ventana. El cálculo no se toca.

CREATE OR REPLACE FUNCTION public.mayoristas_rehacer_resumen()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v integer; v_desde date := date_trunc('month', (now() AT TIME ZONE 'America/El_Salvador')::date - interval '6 months')::date;
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN
  CREATE TEMP TABLE _r ON COMMIT DROP AS
  WITH it AS (
    SELECT si.customer_id, si.id AS inv, si.fecha, max(si.total) AS total_factura,
           max(ii.total_linea) AS total_linea,
           max(coalesce(ii.costo_unitario, 0) * coalesce(ii.cantidad, 0)) AS costo_linea,
           CASE WHEN bool_or(pp.mayoreo > 0 AND abs(ii.precio_unitario - pp.mayoreo) < 0.005
                             AND pp.mayoreo < coalesce(nullif(pp.vip, 0), pp.vineta) - 0.005) THEN 'plus'
                WHEN bool_or(pp.clinica > 0 AND abs(ii.precio_unitario - pp.clinica) < 0.005
                             AND pp.clinica < coalesce(nullif(pp.vip, 0), pp.vineta) - 0.005) THEN 'mayoreo' END AS precio,
           bool_or(coalesce(lab.acumula_puntos, true)
                   AND NOT EXISTS (SELECT 1 FROM public.puntos_producto_no_acumula x WHERE x.product_id = ii.erp_product_id))
           AND NOT (max(cm.precio) IS NOT NULL
                    AND NOT coalesce(bool_or(public.precio_de_lista(cm.precio, pp.vineta, pp.vip, pp.clinica, pp.mayoreo) IS NULL
                                             OR ii.precio_unitario >= public.precio_de_lista(cm.precio, pp.vineta, pp.vip, pp.clinica, pp.mayoreo) * 0.98), true))
             AS elegible
      FROM public.sales_invoices si
      JOIN public.sales_invoice_items ii ON ii.invoice_id = si.id
      LEFT JOIN public.product_precios pp ON pp.product_id = ii.erp_product_id
           AND coalesce(pp.factor, 1) = coalesce(ii.factor_unidades, 1) AND pp.activo
      LEFT JOIN public.products prd ON prd.id = ii.erp_product_id
      LEFT JOIN public.laboratorios lab ON lab.id = prd.laboratorio_id
      LEFT JOIN public.clientes_mayoristas cm ON cm.customer_id = si.customer_id AND cm.estado = 'aprobado'
     WHERE si.fecha >= v_desde AND si.customer_id IS NOT NULL AND public.venta_valida(si.estado)
     GROUP BY ii.id, si.customer_id, si.id, si.fecha
  ), quienes AS (
    SELECT DISTINCT customer_id FROM it WHERE precio IS NOT NULL
    UNION SELECT customer_id FROM public.clientes_mayoristas
    UNION SELECT id FROM public.customers WHERE name ~ '\([45]\)'
  )
  SELECT it.customer_id, date_trunc('month', it.fecha)::date AS mes,
         round(sum(it.total_linea), 2) AS total,
         round(coalesce(sum(it.total_linea) FILTER (WHERE it.precio = 'mayoreo'), 0), 2) AS a_mayoreo,
         round(coalesce(sum(it.total_linea) FILTER (WHERE it.precio = 'plus'), 0), 2) AS a_plus,
         count(DISTINCT it.inv) AS facturas,
         count(DISTINCT it.inv) FILTER (WHERE it.precio IS NOT NULL) AS facturas_mayoreo,
         round(max(it.total_factura), 2) AS mayor_factura,
         round(sum(it.costo_linea), 2) AS costo,
         max(it.fecha) AS ultima_compra,
         round(coalesce(sum(it.total_linea) FILTER (WHERE it.elegible), 0), 2) AS elegible
    FROM it JOIN quienes q ON q.customer_id = it.customer_id
   GROUP BY 1, 2;
  -- Sólo lo que cambió (2026-12-11): antes se borraban y reinsertaban las
  -- ~9,200 filas de la ventana cada noche (~94k bloques de escritura). Las que
  -- ya no salen del cálculo se borran; las demás se insertan o se actualizan
  -- si algún número cambió. `v` sigue siendo cuántas filas tiene la ventana.
  SELECT count(*) INTO v FROM _r;
  DELETE FROM public.mayoristas_resumen_mensual m
   WHERE m.mes < v_desde - interval '1 year'
      OR (m.mes >= v_desde AND NOT EXISTS (SELECT 1 FROM _r WHERE _r.customer_id = m.customer_id AND _r.mes = m.mes));
  INSERT INTO public.mayoristas_resumen_mensual AS m (customer_id, mes, total, a_mayoreo, a_plus, facturas, facturas_mayoreo, mayor_factura, costo, ultima_compra, elegible)
  SELECT r.* FROM _r r
  LEFT JOIN public.mayoristas_resumen_mensual x ON x.customer_id = r.customer_id AND x.mes = r.mes
  WHERE x.customer_id IS NULL
     OR (x.total, x.a_mayoreo, x.a_plus, x.facturas, x.facturas_mayoreo, x.mayor_factura, x.costo, x.ultima_compra, x.elegible)
        IS DISTINCT FROM (r.total, r.a_mayoreo, r.a_plus, r.facturas, r.facturas_mayoreo, r.mayor_factura, r.costo, r.ultima_compra, r.elegible)
  ON CONFLICT (customer_id, mes) DO UPDATE SET
    total = EXCLUDED.total, a_mayoreo = EXCLUDED.a_mayoreo, a_plus = EXCLUDED.a_plus, facturas = EXCLUDED.facturas,
    facturas_mayoreo = EXCLUDED.facturas_mayoreo, mayor_factura = EXCLUDED.mayor_factura, costo = EXCLUDED.costo,
    ultima_compra = EXCLUDED.ultima_compra, elegible = EXCLUDED.elegible
  WHERE (m.total, m.a_mayoreo, m.a_plus, m.facturas, m.facturas_mayoreo, m.mayor_factura, m.costo, m.ultima_compra, m.elegible)
        IS DISTINCT FROM (EXCLUDED.total, EXCLUDED.a_mayoreo, EXCLUDED.a_plus, EXCLUDED.facturas, EXCLUDED.facturas_mayoreo, EXCLUDED.mayor_factura, EXCLUDED.costo, EXCLUDED.ultima_compra, EXCLUDED.elegible);

  IF public.mayorista_v2(v_hoy) THEN
    CREATE TEMP TABLE _u ON COMMIT DROP AS
    SELECT m.customer_id, m.precio, m.retiro_programado, m.retiro_por_inactividad,
           greatest(m.aprobado_desde,
                    (SELECT max(si.fecha) FROM public.sales_invoices si
                      WHERE si.customer_id = m.customer_id AND public.venta_valida(si.estado))) AS ultima
      FROM public.clientes_mayoristas m
     WHERE m.estado = 'aprobado';

    WITH c AS (
      UPDATE public.clientes_mayoristas m SET retiro_programado = NULL, retiro_por_inactividad = false, updated_at = now()
        FROM _u
       WHERE _u.customer_id = m.customer_id AND m.retiro_por_inactividad AND m.retiro_programado IS NOT NULL
         AND (_u.ultima + interval '6 months')::date - 15 > v_hoy
      RETURNING m.customer_id, m.precio
    )
    INSERT INTO public.clientes_mayoristas_historial (customer_id, accion, estado, precio, origen, nota)
    SELECT customer_id, 'cambio_cancelado', 'aprobado', precio, 'portal', 'Volvió a comprar: se mantiene como Cliente Mayorista' FROM c;

    WITH a AS (
      UPDATE public.clientes_mayoristas m
         SET retiro_programado = greatest((_u.ultima + interval '6 months')::date, v_hoy + 15),
             retiro_por_inactividad = true, precio_programado = NULL, precio_programado_el = NULL, updated_at = now()
        FROM _u
       WHERE _u.customer_id = m.customer_id AND m.retiro_programado IS NULL AND _u.ultima IS NOT NULL
         AND (_u.ultima + interval '6 months')::date - 15 <= v_hoy
      RETURNING m.customer_id, m.precio, m.retiro_programado, _u.ultima
    )
    INSERT INTO public.clientes_mayoristas_historial (customer_id, accion, estado, precio, origen, nota)
    SELECT customer_id, 'retiro_avisado', 'aprobado', precio, 'portal',
           'Seis meses sin compras (desde el ' || to_char(ultima, 'DD/MM/YYYY') || '). Si compras antes, se mantiene · rige el '
             || to_char(retiro_programado, 'DD/MM/YYYY')
      FROM a;
  END IF;

  WITH r AS (
    UPDATE public.clientes_mayoristas SET estado = 'retirado', retiro_programado = NULL, retiro_por_inactividad = false,
           precio_programado = NULL, precio_programado_el = NULL, updated_at = now()
     WHERE estado = 'aprobado' AND retiro_programado <= v_hoy
    RETURNING customer_id, precio
  )
  INSERT INTO public.clientes_mayoristas_historial (customer_id, accion, estado, precio, origen, nota)
  SELECT customer_id, 'retirado', 'retirado', precio, 'portal', 'Rige el retiro avisado 15 días antes' FROM r;

  WITH b AS (
    UPDATE public.clientes_mayoristas SET precio = precio_programado,
           precio_programado = NULL, precio_programado_el = NULL, updated_at = now()
     WHERE estado = 'aprobado' AND precio_programado IS NOT NULL AND precio_programado_el <= v_hoy
    RETURNING customer_id, precio
  )
  INSERT INTO public.clientes_mayoristas_historial (customer_id, accion, estado, precio, origen, nota)
  SELECT customer_id, 'precio_bajado', 'aprobado', precio, 'portal', 'Rige el cambio de precio avisado 15 días antes' FROM b;

  BEGIN
    PERFORM public.mayoristas_vigilar_plazos();
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.audit_logs (action, user_name, source, severity, details)
    VALUES ('MAYORISTAS_VIGILANTE_FALLO', 'Vigilante', 'SYSTEM', 'WARNING', jsonb_build_object('error', SQLERRM));
  END;
  RETURN v;
END $function$;
