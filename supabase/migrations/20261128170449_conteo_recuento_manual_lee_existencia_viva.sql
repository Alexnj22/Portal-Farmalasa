-- Recuento: un lote agregado a mano que después entró al sistema se compara
-- contra la existencia de hoy.
--
-- Bodega (2026-11-28), ENANTYUM PLUS lote 69001: se agregó a mano en el conteo
-- (no estaba en el sistema, 8 contados); después entró al sistema (5). El
-- renglón manual seguía con sistema 0 congelado, así que el recuento de 5 decía
-- +5 y el ajuste (que mueve la diferencia) habría dejado 10. Al revés con
-- PEDIASURE FRESA 90691NR: cerrado en 0 con 6 en sistema, diferencia 0, el
-- ajuste no habría sacado nada.
--
-- Con el conteo en revisión (modo por lote), el renglón manual con lote real
-- lee la existencia viva de ese lote, salvo que otro renglón del sistema ya
-- represente el mismo lote (sería contarlo dos veces). Después se ponen al día
-- los renglones manuales ya recontados de los conteos en revisión.

SET lock_timeout = '5s';

DO $mig$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.conteo_sistema_del_item(uuid)'::regprocedure);
  v_new := replace(v_def,
    E'  ELSIF v_item.es_agregado_manual THEN\n    v_sistema := v_item.sistema_cantidad;\n',
    E'  ELSIF v_item.es_agregado_manual AND v_conteo.status = ''FINALIZADO'' AND v_conteo.modo <> ''SIMPLE''\n'
    || E'        AND upper(btrim(COALESCE(v_item.lote, ''''))) NOT IN ('''', ''GENERICO'')\n'
    || E'        AND NOT EXISTS (SELECT 1 FROM public.conteo_inventario_items o\n'
    || E'                        WHERE o.conteo_id = v_item.conteo_id AND NOT o.es_agregado_manual\n'
    || E'                          AND o.erp_product_id = v_item.erp_product_id AND o.is_vencidos = v_item.is_vencidos\n'
    || E'                          AND o.grupo_key = v_item.grupo_key\n'
    || E'                          AND upper(btrim(o.lote)) = upper(btrim(v_item.lote))) THEN\n'
    || E'    -- Recuento (2026-11-28): el lote agregado a mano que después entró al\n'
    || E'    -- sistema se compara contra lo que hay hoy (ENANTYUM 69001 de Bodega).\n'
    || E'    SELECT COALESCE(sum(i.cantidad), 0)::int INTO v_sistema\n'
    || E'    FROM public.inventory i\n'
    || E'    JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id\n'
    || E'    WHERE m.branch_id = v_conteo.branch_id\n'
    || E'      AND i.erp_product_id = v_item.erp_product_id\n'
    || E'      AND i.is_vencidos = v_item.is_vencidos\n'
    || E'      AND v_item.grupo_key IN (\n'
    || E'            public.conteo_grupo_key(i.erp_product_id, i.presentacion),\n'
    || E'            ''P:'' || upper(btrim(COALESCE(i.presentacion, ''''))))\n'
    || E'      AND upper(btrim(i.lote)) = upper(btrim(v_item.lote));\n'
    || E'  ELSIF v_item.es_agregado_manual THEN\n    v_sistema := v_item.sistema_cantidad;\n');
  IF v_new = v_def THEN RAISE EXCEPTION 'conteo_sistema_del_item: no se encontró la rama del manual'; END IF;
  EXECUTE v_new;
END
$mig$;

-- Poner al día lo ya recontado.
WITH x AS (
  SELECT i.id, i.fisico_cantidad, public.conteo_sistema_del_item(i.id) AS sis
  FROM public.conteo_inventario_items i
  JOIN public.conteos_inventario c ON c.id = i.conteo_id
  WHERE c.status = 'FINALIZADO' AND i.es_agregado_manual AND i.recontado_at IS NOT NULL
), cambia AS (
  UPDATE public.conteo_inventario_items t
  SET sistema_cantidad = x.sis, diferencia = x.fisico_cantidad - x.sis
  FROM x WHERE t.id = x.id AND x.fisico_cantidad IS NOT NULL AND t.sistema_cantidad IS DISTINCT FROM x.sis
  RETURNING t.id, t.fisico_cantidad, t.sistema_cantidad, t.diferencia, t.estado_item, t.conteo_id
), h AS (
  INSERT INTO public.conteo_inventario_item_history
    (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
  SELECT id, fisico_cantidad, sistema_cantidad, diferencia, estado_item,
         'Existencia al día: el lote entró al sistema después del conteo', NULL, 'RECUENTO'
  FROM cambia RETURNING 1
)
SELECT public.recalcular_totales_conteo(c) FROM (SELECT DISTINCT conteo_id c FROM cambia) d;
