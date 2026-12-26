SET lock_timeout = '5s';

-- Por qué no se puede corregir ahora el lote de un producto (2026-12-22). El
-- conteo guarda la diferencia por lote que midió: si alguien mueve unidades de
-- un lote a otro entre finalizarlo y ajustar la caja, el ajuste lo repite.
-- La consulta `corregir-lote-inventario`: va ANTES de desplegarla. Null = se puede.
CREATE OR REPLACE FUNCTION public.lote_frenado_por_conteo(p_branch_id bigint, p_product_id integer) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM conteos_inventario c JOIN conteo_inventario_items i ON i.conteo_id = c.id
                  WHERE c.branch_id = p_branch_id AND c.status = 'FINALIZADO' AND i.erp_product_id = p_product_id AND NOT i.is_vencidos)
      THEN 'Ese producto está en un conteo por aprobar. Corrígelo cuando se apruebe.'
    WHEN EXISTS (SELECT 1 FROM conteos_inventario c JOIN conteo_caja_movimiento m ON m.conteo_id = c.id
                  WHERE c.branch_id = p_branch_id AND m.erp_product_id = p_product_id AND NOT m.is_vencidos
                    AND m.estado IN ('POR_AUTORIZAR', 'PENDIENTE', 'APLICANDO', 'INCIERTO', 'ERROR'))
      THEN 'El último conteo de ese producto todavía no termina de ajustarse en la caja. Corrígelo después.'
  END;
$$;
REVOKE EXECUTE ON FUNCTION public.lote_frenado_por_conteo(bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lote_frenado_por_conteo(bigint, integer) TO service_role;
NOTIFY pgrst, 'reload schema';
