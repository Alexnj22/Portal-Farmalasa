SET lock_timeout = '5s';

-- La factura que repone una nota de crédito (2026-12-10, usuario: «que salga
-- ahí para cargar de un solo»). Cofarsal acredita lo que vino mal con una nota
-- y manda una factura nueva por el MISMO monto (la 5058 y la 23633, $802.45).
-- Se busca así: mismo proveedor, factura o crédito fiscal, mismo total, de
-- una semana antes de la nota en adelante, sin anular y sin cargar. La
-- pantalla la muestra en la tarjeta de la nota con «Cargar factura», que abre
-- la carga de siempre (con su revisión y su reparto).
CREATE OR REPLACE FUNCTION public.compra_nota_reposicion(p_doc bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
  SELECT jsonb_build_object('id', f.id, 'numero_control', f.numero_control, 'monto_total', f.monto_total,
                            'fecha_emision', f.fecha_emision, 'emisor_nit', f.emisor_nit, 'proveedor', f.emisor_nombre)
    FROM public.purchase_dte_documents n
    JOIN public.purchase_dte_documents f
      ON f.emisor_nit = n.emisor_nit AND f.tipo_dte IN ('01', '03') AND f.monto_total = n.monto_total
     AND f.id IS DISTINCT FROM n.documento_relacionado_id
     AND f.created_at > n.created_at - interval '7 days'
     AND NOT coalesce(f.invalidado, false)
   WHERE n.id = p_doc
     AND NOT EXISTS (SELECT 1 FROM public.compra_carga c
                      WHERE c.document_id = f.id AND c.estado IN ('enviando', 'verificada', 'sin_verificar'))
     AND NOT EXISTS (SELECT 1 FROM public.purchase_receipts r
                      WHERE f.sello_recibido IS NOT NULL AND r.sello_recibido = f.sello_recibido
                        AND coalesce(r.estado, '') <> 'anulada')
   ORDER BY abs(extract(epoch FROM f.created_at - n.created_at))
   LIMIT 1;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_reposicion(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_reposicion(bigint) TO service_role;

-- jsonb-agg: los renglones de UNA nota (un puñado de filas).
CREATE OR REPLACE FUNCTION public.compra_nota_auto_estado(p_doc bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
  WITH a AS (
    SELECT * FROM public.compra_nota_auto WHERE document_id = p_doc
  ), x AS (
    SELECT t.r, t.ord, e.estado AS eestado, e.nota AS enota, e.descripcion AS edesc,
           (t.r->>'como' = 'faltante' OR coalesce(e.estado = 'salio', false)) AS resuelto
      FROM a CROSS JOIN LATERAL jsonb_array_elements(a.renglones) WITH ORDINALITY t(r, ord)
      LEFT JOIN public.compra_renglon_erroneo e ON e.id = nullif(t.r->>'erroneo_id', '')::bigint
  )
  SELECT jsonb_build_object(
    'document_id', a.document_id, 'numero_control', d.numero_control, 'proveedor', d.emisor_nombre,
    'monto_total', d.monto_total, 'fecha_emision', d.fecha_emision,
    'estado', a.estado, 'detalle', a.detalle, 'created_at', a.created_at,
    'total', (SELECT count(*) FROM x),
    'resueltos', (SELECT count(*) FROM x WHERE x.resuelto),
    'reposicion', public.compra_nota_reposicion(a.document_id),
    'renglones', (SELECT coalesce(jsonb_agg(x.r || jsonb_build_object('resuelto', x.resuelto,
                    'erroneo_estado', x.eestado, 'erroneo_nota', x.enota, 'erroneo_descripcion', x.edesc)
                    ORDER BY x.ord), '[]'::jsonb) FROM x))
    FROM a JOIN public.purchase_dte_documents d ON d.id = a.document_id;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_auto_estado(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_auto_estado(bigint) TO service_role;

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
             'monto_total', d.monto_total, 'fecha_emision', d.fecha_emision,
             'reposicion', public.compra_nota_reposicion(d.id)) ORDER BY d.created_at DESC), '[]'::json)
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
