SET lock_timeout = '5s';

-- El costo de Compras sólo con el permiso de costos, aunque se tenga el módulo
-- (usuario, 2026-12-18: «permiso»). Hoy todos los cargos con Compras o Cargar
-- compra ya ven costos: nadie pierde nada; es para que un cargo nuevo con el
-- módulo no herede el costo.
--
-- Las cuatro funciones que la pantalla usa son DEFINER y siguen igual; el
-- costo (y el monto que se deriva de él) sale en null sin `auth_ve_costos()`.
-- Las columnas de costo de las cuatro tablas salen de la API: ninguna pantalla
-- las lee directo, y las funciones INVOKER que las leen no las piden.
--
-- Metas no se toca: su `margen_pct` es el % de ganancia que se configura para
-- convertir un gasto en meta de venta, no un costo. Distribución va en la rama
-- de la distribuidora (sesion/nucleo): su pantalla lee el costo directo.
CREATE OR REPLACE FUNCTION public.get_compra_entregas_pendientes()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT ((SELECT public.auth_has_module_permission('cargar_compra', 'can_view'))
       OR (SELECT public.auth_has_module_permission('compras', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
             'id', en.id, 'proveedor', en.emisor_nombre, 'emisor_nit', en.emisor_nit, 'descripcion', en.descripcion,
             'lote', en.lote, 'vence', en.vence, 'unidades', en.unidades, 'costo_unidad', CASE WHEN (SELECT public.auth_ve_costos()) THEN en.costo_unidad END,
             'entregado_at', en.entregado_at, 'entregado_por', en.entregado_por,
             'dias', (current_date - (en.entregado_at AT TIME ZONE 'America/El_Salvador')::date),
             'solicitud', en.approval_request_id) ORDER BY en.entregado_at), '[]'::json)
      FROM public.compra_entrega_proveedor en
     WHERE en.estado = 'esperando_nota'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_compra_erroneos()
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(json_agg(to_json(t) ORDER BY t.created_at DESC), '[]'::json) FROM (
    SELECT e.id, e.document_id, e.manual_id, e.emisor_nombre, e.descripcion, e.codigo_proveedor,
           e.product_id, e.es_generico, e.unidades, CASE WHEN (SELECT public.auth_ve_costos()) THEN e.costo_unitario END AS costo_unitario, e.erp_compra_id,
           e.estado, e.erp_traslado_id, e.en_vencidos_at, e.nota, e.marcado_por, em.name AS marcado_nombre, e.created_at,
           e.updated_at, e.nota_credito_document_id, e.nota_papel_id, e.motivo,
           coalesce(f.numero_control, m.numero) AS factura,
           coalesce(f.fecha_emision, m.fecha_emision) AS factura_fecha,
           (e.manual_id IS NOT NULL) AS factura_en_papel,
           coalesce(nc.numero_control, np.numero) AS nota_numero,
           coalesce(nc.fecha_emision, np.fecha) AS nota_fecha,
           coalesce(nc.monto_total, np.total) AS nota_total,
           CASE WHEN np.id IS NOT NULL THEN json_build_object(
             'id', np.id, 'numero', np.numero, 'serie', np.serie, 'fecha', np.fecha,
             'subtotal', np.subtotal, 'iva', np.iva, 'total', np.total, 'estado', np.estado, 'error', np.error)
           END AS nota_papel,
           (SELECT coalesce(json_agg(json_build_object(
                     'id', n.id, 'numero', n.numero_control, 'fecha', n.fecha_emision, 'total', n.monto_total,
                     'relacionada', n.documento_relacionado_id = e.document_id)
                   ORDER BY (n.documento_relacionado_id = e.document_id) DESC NULLS LAST, n.fecha_emision), '[]'::json)
              FROM public.purchase_dte_documents n
             WHERE n.tipo_dte = '05' AND NOT coalesce(n.invalidado, false)
               AND n.emisor_nit = e.emisor_nit AND n.fecha_emision >= coalesce(f.fecha_emision, m.fecha_emision)
           ) AS notas_candidatas
      FROM public.compra_renglon_erroneo e
      LEFT JOIN public.purchase_dte_documents f ON f.id = e.document_id
      LEFT JOIN public.compra_documento_manual m ON m.id = e.manual_id
      LEFT JOIN public.purchase_dte_documents nc ON nc.id = e.nota_credito_document_id
      LEFT JOIN public.compra_nota_credito_papel np ON np.id = e.nota_papel_id
      LEFT JOIN public.employees em ON em.id = e.marcado_por
     WHERE e.estado <> 'deshecho'
       AND ((SELECT auth_has_module_permission('compras','can_view'))
         OR (SELECT auth_has_module_permission('cargar_compra','can_view')))
  ) t;
$function$;

CREATE OR REPLACE FUNCTION public.get_compra_por_llegar_json()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT ((SELECT public.auth_has_module_permission('cargar_compra', 'can_view'))
       OR (SELECT public.auth_has_module_permission('compras', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(to_json(t) ORDER BY t.abierto DESC, t.fecha_documento, t.id), '[]'::json)
      FROM (
        SELECT f.id, f.estado, f.faltan, f.nota, f.cambiado_at, f.created_at,
               f.estado IN ('por_llegar', 'reclamar', 'con_nota', 'saliendo', 'sin_verificar') AS abierto,
               (current_date - g.fecha_documento) AS dias,
               g.fecha_documento, g.proveedor_nombre, g.proveedor_nit, g.tipo_documento, g.numero_documento,
               g.erp_product_id, g.producto, g.descripcion_proveedor, g.presentacion, g.lote, g.erp_compra_id,
               g.unidades, g.llegaron, CASE WHEN (SELECT public.auth_ve_costos()) THEN g.costo_unidad END AS costo_unidad,
               f.recibido, to_char(g.vence, 'YYYY-MM') AS vence,
               (SELECT coalesce(p.perecedero, false) AND NOT coalesce(p.regulado, true)
                  FROM public.products p WHERE p.id = g.erp_product_id) AS pide_vence, CASE WHEN (SELECT public.auth_ve_costos()) THEN round(f.faltan * g.costo_unidad, 2) END AS monto,
               f.cambiado_por, e.name AS cambiado_por_nombre,
               f.nota_credito_document_id, f.nota_papel_id, f.salida,
               coalesce(nc.numero_control, np.numero) AS nota_numero,
               coalesce(nc.fecha_emision, np.fecha) AS nota_fecha,
               coalesce(nc.monto_total, np.total) AS nota_total,
               CASE WHEN np.id IS NOT NULL THEN json_build_object(
                 'id', np.id, 'numero', np.numero, 'serie', np.serie, 'fecha', np.fecha,
                 'subtotal', np.subtotal, 'iva', np.iva, 'total', np.total, 'estado', np.estado, 'error', np.error)
               END AS nota_papel,
               CASE WHEN f.estado IN ('por_llegar', 'reclamar') THEN (
                 SELECT coalesce(json_agg(json_build_object(
                          'id', n.id, 'numero', n.numero_control, 'fecha', n.fecha_emision, 'total', n.monto_total,
                          'relacionada', n.documento_relacionado_id = g.document_id)
                        ORDER BY (n.documento_relacionado_id = g.document_id) DESC NULLS LAST, n.fecha_emision), '[]'::json)
                   FROM public.purchase_dte_documents n
                  WHERE n.tipo_dte = '05' AND NOT coalesce(n.invalidado, false)
                    AND n.emisor_nit = g.proveedor_nit AND n.fecha_emision >= g.fecha_documento)
               END AS notas_candidatas
          FROM public.compra_por_llegar f
          JOIN public.compra_registro g ON g.id = f.registro_id
          LEFT JOIN public.employees e ON e.id = f.cambiado_por
          LEFT JOIN public.purchase_dte_documents nc ON nc.id = f.nota_credito_document_id
          LEFT JOIN public.compra_nota_credito_papel np ON np.id = f.nota_papel_id
         WHERE f.estado IN ('por_llegar', 'reclamar', 'con_nota', 'saliendo', 'sin_verificar')
            OR f.cambiado_at > now() - interval '60 days'
      ) t
  );
END $function$;

CREATE OR REPLACE FUNCTION public.get_compra_registro_json(p_desde date, p_hasta date)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT ((SELECT public.auth_has_module_permission('cargar_compra', 'can_view'))
       OR (SELECT public.auth_has_module_permission('compras', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(CASE WHEN (SELECT public.auth_ve_costos()) THEN to_json(t)
                                ELSE (to_jsonb(t) || '{"costo": null, "costo_anterior": null, "costo_unidad": null}'::jsonb)::json END
                           ORDER BY t.fecha_documento DESC, t.carga_id DESC, t.renglon), '[]'::json)
      FROM (
        SELECT g.*, e.name AS cargado_por_nombre,
               CASE WHEN g.tipo = 'consumo' OR g.erp_compra_id IS NULL THEN NULL
                    WHEN pr.id IS NULL THEN 'sin_copia'
                    WHEN EXISTS (SELECT 1 FROM public.purchase_receipt_items i
                                  WHERE i.receipt_id = pr.id AND i.erp_product_id = g.erp_product_id
                                    AND (abs(i.cantidad - g.unidades) < 0.001 OR abs(i.cantidad - g.cantidad) < 0.001)
                                    AND abs(i.total_linea - round(g.cantidad * g.costo, 2)) <= 0.02) THEN 'cuadra'
                    WHEN g.lotes IS NOT NULL AND EXISTS (
                           SELECT 1 FROM public.purchase_receipt_items i
                            WHERE i.receipt_id = pr.id AND i.erp_product_id = g.erp_product_id
                           HAVING abs(sum(i.cantidad) - g.unidades) < 0.001
                              AND abs(sum(i.total_linea) - round(g.cantidad * g.costo, 2)) <= 0.02) THEN 'cuadra'
                    ELSE 'difiere' END AS en_sistema
          FROM public.compra_registro g
          LEFT JOIN public.employees e ON e.id = g.cargado_por
          LEFT JOIN LATERAL (SELECT pr.id FROM public.purchase_receipts pr
                              WHERE pr.erp_purchase_id = g.erp_compra_id AND pr.branch_id = 30 LIMIT 1) pr ON true
         WHERE g.fecha_documento BETWEEN p_desde AND p_hasta
      ) t
  );
END $function$;

CREATE OR REPLACE FUNCTION public.costo_fuera_de_la_api()
RETURNS TABLE (tabla regclass, columnas text[])
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $fn$
  VALUES ('public.lotes'::regclass,                      ARRAY['costo_unidad', 'costo_confirmado']),
         ('public.lote_kardex'::regclass,                ARRAY['costo_unidad']),
         ('public.producto_presentaciones'::regclass,    ARRAY['costo']),
         ('public.mayoristas_resumen_mensual'::regclass, ARRAY['costo']),
         ('public.compra_registro'::regclass,            ARRAY['costo', 'costo_anterior', 'costo_unidad']),
         ('public.compra_entrega_proveedor'::regclass,   ARRAY['costo_unidad']),
         ('public.compra_renglon_erroneo'::regclass,     ARRAY['costo_unitario']),
         ('public.producto_alta_portal'::regclass,       ARRAY['costo']);
$fn$;

SELECT public.regrant_sin_costo(f.tabla, f.columnas) FROM public.costo_fuera_de_la_api() f
 WHERE f.tabla IN ('public.compra_registro'::regclass, 'public.compra_entrega_proveedor'::regclass,
                   'public.compra_renglon_erroneo'::regclass, 'public.producto_alta_portal'::regclass);
