-- Un lote agregado a mano toma la existencia de SU vencimiento (2026-11-30).
--
-- NUTRILON 1 PREMIUM (4074) en el conteo total de Bodega: el lote 101543316 se
-- agregó a mano dos veces, con vence 12/2027 y 09/2027. El sistema lo tiene
-- sólo en 12/2027 (4 latas). La rama de «lote agregado a mano que entró al
-- sistema» comparaba sólo el lote, así que las DOS filas tomaban 4: el producto
-- mostraba 10 en sistema contra 6 reales, y el ajuste habría descargado 4 latas
-- de más (quedaba en 2 contando 6).
--
-- Regla: la fila toma la existencia de su lote CON su vencimiento. La existencia
-- de ese lote en un vencimiento que ninguna fila agregada tiene (el caso del
-- ENANTYUM 69001, para el que nació la rama) va a UNA sola fila: la de más
-- contado. Así nunca se cuenta dos veces.
--
-- Medido antes de aplicar: de las 11 filas agregadas con existencia en conteos
-- en revisión, sólo cambia NUTRILON 09/2027 (4 → 0).
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.conteo_sistema_del_item(p_item_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_item public.conteo_inventario_items%ROWTYPE;
  v_conteo public.conteos_inventario%ROWTYPE;
  v_sistema int4;
BEGIN
  SELECT * INTO v_item FROM public.conteo_inventario_items WHERE id = p_item_id;
  SELECT * INTO v_conteo FROM public.conteos_inventario WHERE id = v_item.conteo_id;

  -- Mismo criterio que `guardar_conteo_item`.
  IF v_conteo.fuente_sistema = 'HOJA' THEN
    v_sistema := COALESCE(v_item.sistema_inicial, v_item.sistema_cantidad);
  ELSIF v_item.es_agregado_manual AND v_conteo.status = 'FINALIZADO' AND v_conteo.modo <> 'SIMPLE'
        AND upper(btrim(COALESCE(v_item.lote, ''))) NOT IN ('', 'GENERICO')
        AND NOT EXISTS (SELECT 1 FROM public.conteo_inventario_items o
                        WHERE o.conteo_id = v_item.conteo_id AND NOT o.es_agregado_manual
                          AND o.erp_product_id = v_item.erp_product_id AND o.is_vencidos = v_item.is_vencidos
                          AND o.grupo_key = v_item.grupo_key
                          AND upper(btrim(o.lote)) = upper(btrim(v_item.lote))) THEN
    -- Recuento (2026-11-28): el lote agregado a mano que después entró al
    -- sistema se compara contra lo que hay hoy (ENANTYUM 69001 de Bodega).
    -- Por vencimiento (2026-11-30, NUTRILON 101543316): cada fila toma su
    -- fecha; la existencia en una fecha que ninguna fila agregada tiene va a
    -- una sola fila (la de más contado), nunca a todas.
    SELECT COALESCE(sum(i.cantidad), 0)::int INTO v_sistema
    FROM public.inventory i
    JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id
    WHERE m.branch_id = v_conteo.branch_id
      AND i.erp_product_id = v_item.erp_product_id
      AND i.is_vencidos = v_item.is_vencidos
      AND v_item.grupo_key IN (
            public.conteo_grupo_key(i.erp_product_id, i.presentacion),
            'P:' || upper(btrim(COALESCE(i.presentacion, ''))))
      AND upper(btrim(i.lote)) = upper(btrim(v_item.lote))
      AND (i.fecha_vencimiento IS NOT DISTINCT FROM v_item.fecha_vencimiento
           OR (NOT EXISTS (SELECT 1 FROM public.conteo_inventario_items o
                           WHERE o.conteo_id = v_item.conteo_id AND o.es_agregado_manual
                             AND o.erp_product_id = v_item.erp_product_id AND o.is_vencidos = v_item.is_vencidos
                             AND o.grupo_key = v_item.grupo_key
                             AND upper(btrim(o.lote)) = upper(btrim(v_item.lote))
                             AND o.fecha_vencimiento IS NOT DISTINCT FROM i.fecha_vencimiento)
               AND v_item.id = (SELECT o.id FROM public.conteo_inventario_items o
                                WHERE o.conteo_id = v_item.conteo_id AND o.es_agregado_manual
                                  AND o.erp_product_id = v_item.erp_product_id AND o.is_vencidos = v_item.is_vencidos
                                  AND o.grupo_key = v_item.grupo_key
                                  AND upper(btrim(o.lote)) = upper(btrim(v_item.lote))
                                ORDER BY o.fisico_cantidad DESC NULLS LAST, o.id
                                LIMIT 1)));
  ELSIF v_item.es_agregado_manual THEN
    v_sistema := v_item.sistema_cantidad;
  ELSIF v_item.source_sync_key IS NOT NULL THEN
    SELECT COALESCE((SELECT cantidad FROM public.inventory WHERE sync_key = v_item.source_sync_key), 0)
    INTO v_sistema;
  ELSE
    SELECT COALESCE(sum(i.cantidad), 0)::int INTO v_sistema
    FROM public.inventory i
    JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id
    WHERE m.branch_id = v_conteo.branch_id
      AND i.erp_product_id = v_item.erp_product_id
      AND i.is_vencidos = v_item.is_vencidos
      AND v_item.grupo_key IN (
            public.conteo_grupo_key(i.erp_product_id, i.presentacion),
            'P:' || upper(btrim(COALESCE(i.presentacion, ''))))
      AND (v_conteo.modo = 'SIMPLE'
           OR (i.lote IS NOT DISTINCT FROM (CASE WHEN v_item.etiqueta_corregida THEN v_item.lote_sistema ELSE v_item.lote END)
               AND i.fecha_vencimiento IS NOT DISTINCT FROM (CASE WHEN v_item.etiqueta_corregida THEN v_item.vence_sistema ELSE v_item.fecha_vencimiento END)));
  END IF;
  RETURN COALESCE(v_sistema, 0);
END;
$function$;

-- La fila de NUTRILON 09/2027 del conteo total de Bodega guardó el 4 viejo.
UPDATE public.conteo_inventario_items t
SET sistema_cantidad = s.sis,
    diferencia = t.fisico_cantidad - s.sis,
    estado_item = CASE WHEN t.fisico_cantidad = 0 AND s.sis > 0 THEN 'SIN_UBICAR' ELSE 'CONTADO' END
FROM (SELECT id, public.conteo_sistema_del_item(id) AS sis
      FROM public.conteo_inventario_items
      WHERE conteo_id = '01bde35c-92ae-44f0-a7ef-1da31dd27597'
        AND erp_product_id = 4074 AND es_agregado_manual) s
WHERE t.id = s.id AND t.fisico_cantidad IS NOT NULL
  AND t.sistema_cantidad IS DISTINCT FROM s.sis;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.conteos_inventario WHERE id = '01bde35c-92ae-44f0-a7ef-1da31dd27597') THEN
    PERFORM public.recalcular_totales_conteo('01bde35c-92ae-44f0-a7ef-1da31dd27597');
  END IF;
END $$;
