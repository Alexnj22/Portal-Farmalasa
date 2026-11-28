-- Recuento más fácil (auditoría de Bodega, 2026-11-28).
--
-- 1. Filtro «Por recontar»: productos con diferencia que todavía no se cerraron
--    en el recuento (no todos sus renglones recontados). «Con diferencia»
--    seguía mostrando los 1,180, también los ya cerrados.
-- 2. Dos avisos nuevos en la lista de lo que hay que revisar antes de aprobar
--    (`conteo_caja_problemas_de`):
--    - LOTE_ENTRO_DESPUES (frena): un lote agregado a mano en el conteo que
--      después entró al sistema y no se recontó. El ajuste mueve la diferencia
--      contra el sistema del conteo (0) y lo sumaría dos veces (NOMAGEST
--      2605453: 30 contados, hoy 110).
--    - LOTE_PARECIDO (avisa): un lote escrito a mano que no existe en el
--      sistema pero se parece a uno que sí (PBIC-648-2526 contra
--      PBIC-648-23626). Al aprobar crearía un lote que no existe.

SET lock_timeout = '5s';

DO $mig$
DECLARE v_def text; v_new text;
BEGIN
  -- ── 1a. Productos ────────────────────────────────────────────────────────
  v_def := pg_get_functiondef('public.get_conteo_products_page(uuid,text,text,integer,integer,integer,text,text,text)'::regprocedure);
  v_new := replace(v_def,
    E'v_filtro := CASE WHEN p_filtro IN (''DIFERENCIA'', ''SIN_UBICAR'') AND NOT v_ver',
    E'v_filtro := CASE WHEN p_filtro IN (''DIFERENCIA'', ''SIN_UBICAR'', ''POR_RECONTAR'') AND NOT v_ver');
  v_new := replace(v_new,
    E'         OR (v_filtro = ''RECONTADOS'' AND o.recontados_count > 0))\n',
    E'         OR (v_filtro = ''RECONTADOS'' AND o.recontados_count > 0)\n'
    || E'         -- Por recontar (2026-11-28): con diferencia y sin cerrar en el recuento.\n'
    || E'         OR (v_filtro = ''POR_RECONTAR'' AND o.con_diferencia_count > 0\n'
    || E'             AND coalesce(o.diferencia_total, 0) <> 0 AND o.recontados_count < o.item_count))\n');
  IF v_new = v_def OR position('POR_RECONTAR'' AND o.con_diferencia_count' in v_new) = 0
     OR position('''SIN_UBICAR'', ''POR_RECONTAR'')' in v_new) = 0 THEN
    RAISE EXCEPTION 'get_conteo_products_page: no se encontraron los puntos de entrada';
  END IF;
  EXECUTE v_new;

  -- ── 1b. Renglones: «Por recontar» trae todos los del producto ───────────
  v_def := pg_get_functiondef('public.get_conteo_items_search(uuid,text,text,integer,integer,integer,integer[],text)'::regprocedure);
  v_new := replace(v_def,
    E'WHERE (v_filtro = ''TODOS'' OR v_filtro IS NULL OR v_filtro = ''RECONTADOS''\n',
    E'WHERE (v_filtro = ''TODOS'' OR v_filtro IS NULL OR v_filtro IN (''RECONTADOS'', ''POR_RECONTAR'')\n');
  IF v_new = v_def THEN RAISE EXCEPTION 'get_conteo_items_search: no se encontró el filtro'; END IF;
  EXECUTE v_new;

  -- ── 2. Avisos ────────────────────────────────────────────────────────────
  v_def := pg_get_functiondef('public.conteo_caja_problemas_de(uuid)'::regprocedure);
  v_new := replace(v_def,
    E'  UNION ALL\n  -- Una presentación sin contenido conocido',
    E'  UNION ALL\n'
    || E'  -- Lote agregado a mano que entró al sistema después del conteo y no se\n'
    || E'  -- recontó (2026-11-28): el ajuste lo sumaría dos veces.\n'
    || E'  SELECT DISTINCT ON (m.erp_product_id, m.is_vencidos, m.lote) m.erp_product_id, m.is_vencidos, ''LOTE_ENTRO_DESPUES''::text,\n'
    || E'         format(''El lote %s entró al sistema después del conteo. Recuéntalo para que no se sume dos veces.'', m.lote), true\n'
    || E'  FROM public.conteo_inventario_items m\n'
    || E'  JOIN public.conteos_inventario c ON c.id = m.conteo_id AND c.status = ''FINALIZADO'' AND c.modo <> ''SIMPLE''\n'
    || E'  WHERE m.conteo_id = p_conteo_id AND m.es_agregado_manual AND m.recontado_at IS NULL\n'
    || E'    AND m.fisico_cantidad IS NOT NULL AND NOT public.conteo_lote_es_generico(m.lote)\n'
    || E'    AND public.conteo_sistema_del_item(m.id) > 0\n'
    || E'  UNION ALL\n'
    || E'  -- Lote escrito a mano parecido a uno del sistema (2026-11-28).\n'
    || E'  SELECT DISTINCT ON (m.erp_product_id, m.is_vencidos, m.lote) m.erp_product_id, m.is_vencidos, ''LOTE_PARECIDO''::text,\n'
    || E'         format(''El lote %s no existe en el sistema y se parece a %s. Revisa si es el mismo.'', m.lote, i.lote), false\n'
    || E'  FROM public.conteo_inventario_items m\n'
    || E'  JOIN public.erp_sucursal_map sm ON sm.branch_id = v_branch\n'
    || E'  JOIN public.inventory i ON i.erp_sucursal_id = sm.erp_sucursal_id AND i.erp_product_id = m.erp_product_id\n'
    || E'                        AND NOT public.conteo_lote_es_generico(i.lote)\n'
    || E'  CROSS JOIN LATERAL (SELECT upper(regexp_replace(m.lote, ''[^A-Za-z0-9]'', '''', ''g'')) AS a,\n'
    || E'                             upper(regexp_replace(i.lote, ''[^A-Za-z0-9]'', '''', ''g'')) AS b) n\n'
    || E'  WHERE m.conteo_id = p_conteo_id AND m.es_agregado_manual AND coalesce(m.fisico_cantidad, 0) > 0\n'
    || E'    AND NOT public.conteo_lote_es_generico(m.lote)\n'
    || E'    AND length(n.a) >= 5 AND length(n.b) >= 5 AND n.a <> n.b\n'
    || E'    AND (left(n.a, 6) = left(n.b, 6) OR n.a LIKE n.b || ''%'' OR n.b LIKE n.a || ''%'')\n'
    || E'    AND NOT EXISTS (SELECT 1 FROM public.inventory j\n'
    || E'                    WHERE j.erp_sucursal_id = sm.erp_sucursal_id AND j.erp_product_id = m.erp_product_id\n'
    || E'                      AND upper(regexp_replace(j.lote, ''[^A-Za-z0-9]'', '''', ''g'')) = n.a)\n'
    || E'  UNION ALL\n  -- Una presentación sin contenido conocido');
  IF v_new = v_def THEN RAISE EXCEPTION 'conteo_caja_problemas_de: no se encontró SIN_FACTOR'; END IF;
  EXECUTE v_new;
END
$mig$;
