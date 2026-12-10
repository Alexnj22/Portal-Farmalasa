SET lock_timeout = '5s';

-- Las notas de crédito que todavía no pasó el proceso automático y tienen con
-- qué cruzarse (su proveedor tiene algo por error pendiente). La pantalla las
-- muestra con «Ver qué haría» y «Procesar»: así una nota anterior al proceso
-- automático (la 5058 de Cofarsal) la aplica una persona cuando lo decide.
CREATE OR REPLACE FUNCTION public.get_compra_notas_sin_procesar()
RETURNS json
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
BEGIN
  IF NOT ((SELECT public.auth_has_module_permission('cargar_compra', 'can_view'))
       OR (SELECT public.auth_has_module_permission('compras', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
             'id', d.id, 'numero_control', d.numero_control, 'proveedor', d.emisor_nombre,
             'monto_total', d.monto_total, 'fecha_emision', d.fecha_emision) ORDER BY d.created_at DESC), '[]'::json)
      FROM public.purchase_dte_documents d
     WHERE d.tipo_dte = '05' AND NOT coalesce(d.invalidado, false)
       AND d.created_at > now() - interval '30 days'
       AND NOT EXISTS (SELECT 1 FROM public.compra_nota_auto a WHERE a.document_id = d.id)
       AND NOT EXISTS (SELECT 1 FROM public.compra_renglon_erroneo e WHERE e.nota_credito_document_id = d.id)
       AND EXISTS (SELECT 1 FROM public.compra_renglon_erroneo e
                    WHERE e.emisor_nit = d.emisor_nit AND e.estado IN ('en_vencidos', 'por_mover')
                      AND e.nota_credito_document_id IS NULL AND e.nota_papel_id IS NULL));
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_compra_notas_sin_procesar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_compra_notas_sin_procesar() TO authenticated, service_role;
