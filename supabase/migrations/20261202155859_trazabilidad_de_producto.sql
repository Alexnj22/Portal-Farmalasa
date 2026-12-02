SET lock_timeout = '5s';

-- Informe de trazabilidad de un producto (2026-12-02): de dónde vino un lote,
-- dónde estuvo y en qué condiciones. Antes se armaba a mano (DICLO K, Frenaler);
-- ahora la vista `/trazabilidad` lo pide aquí y lo imprime.
-- Módulo `trazabilidad`: admin (Gerente General, Administrador, Talento Humano,
-- Supervisor/a de Ventas) y Jefe/a de Compras y Logística — decisión del usuario.

-- 1. Buscar: las recepciones de un producto (por el buscador único) y los
--    productos erróneos de proveedor (por la descripción de la factura, porque
--    en inventario todos son el mismo genérico 5307).
CREATE OR REPLACE FUNCTION public.trazabilidad_buscar(p_q text)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_res json;
  v_palabras jsonb;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('trazabilidad', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes acceso a trazabilidad' USING ERRCODE = '42501';
  END IF;
  IF length(trim(coalesce(p_q, ''))) < 2 THEN
    RETURN '[]'::json;
  END IF;
  v_palabras := public.busqueda_palabras(p_q);

  WITH prod AS (
    SELECT b.id, b.puntaje
      FROM public.busqueda_productos(p_q, false, false, false, true) b
     WHERE b.id <> 5307
     ORDER BY b.puntaje DESC
     LIMIT 15
  ), compras AS (
    SELECT 'compra'::text AS tipo, i.id::bigint AS ref_id, i.erp_product_id AS product_id,
           p.nombre, i.lote, i.fecha_vencimiento AS vence, i.cantidad,
           r.fecha, r.branch_id, br.name AS sucursal, r.proveedor, NULL::text AS estado,
           NULL::text AS renglon_factura, pr.puntaje
      FROM prod pr
      JOIN public.purchase_receipt_items i ON i.erp_product_id = pr.id
      JOIN public.purchase_receipts r ON r.id = i.receipt_id
      JOIN public.products p ON p.id = i.erp_product_id
      LEFT JOIN public.branches br ON br.id = r.branch_id
     ORDER BY r.fecha DESC
     LIMIT 80
  ), erroneos AS (
    SELECT 'erroneo'::text, e.id, e.product_id,
           'PRODUCTO ERRÓNEO DE PROVEEDOR', e.numero_lote, NULL::date, e.unidades,
           coalesce(r.fecha, e.created_at::date), r.branch_id, br.name, e.emisor_nombre, e.estado,
           e.descripcion, 1000::numeric
      FROM public.compra_renglon_erroneo e
      LEFT JOIN LATERAL (
        SELECT pr2.fecha, pr2.branch_id FROM public.purchase_receipts pr2
         WHERE pr2.erp_purchase_id = e.erp_compra_id ORDER BY pr2.id DESC LIMIT 1
      ) r ON e.erp_compra_id IS NOT NULL
      LEFT JOIN public.branches br ON br.id = r.branch_id
     WHERE e.deshecho_at IS NULL
       AND public.busqueda_coincide(v_palabras, e.descripcion)
     ORDER BY e.created_at DESC
     LIMIT 40
  )
  SELECT coalesce(json_agg(to_json(t) ORDER BY t.fecha DESC, t.ref_id DESC), '[]'::json)
    INTO v_res
    FROM (SELECT * FROM erroneos UNION ALL SELECT * FROM compras) t;
  RETURN v_res;
END;
$$;

-- 2. El informe: todo lo que se sabe de UNA recepción, en un solo objeto.
--    p_tipo 'compra' → p_id = purchase_receipt_items.id
--    p_tipo 'erroneo' → p_id = compra_renglon_erroneo.id
CREATE OR REPLACE FUNCTION public.trazabilidad_informe(p_tipo text, p_id bigint)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_item     public.purchase_receipt_items%ROWTYPE;
  v_rec      public.purchase_receipts%ROWTYPE;
  v_err      public.compra_renglon_erroneo%ROWTYPE;
  v_doc      public.purchase_dte_documents%ROWTYPE;
  v_carga    public.compra_carga%ROWTYPE;
  v_product  integer;
  v_lote     text;
  v_branch   integer;
  v_desde    date;
  v_renglon  jsonb;
  v_hoy      date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('trazabilidad', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes acceso a trazabilidad' USING ERRCODE = '42501';
  END IF;

  IF p_tipo = 'compra' THEN
    SELECT * INTO v_item FROM public.purchase_receipt_items WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró esa recepción'; END IF;
    SELECT * INTO v_rec FROM public.purchase_receipts WHERE id = v_item.receipt_id;
    v_product := v_item.erp_product_id;
    v_lote := v_item.lote;
    SELECT * INTO v_carga FROM public.compra_carga
     WHERE erp_compra_id = v_rec.erp_purchase_id ORDER BY created_at DESC LIMIT 1;
    IF v_carga.id IS NOT NULL THEN
      SELECT x INTO v_renglon FROM jsonb_array_elements(v_carga.revision->'renglones') x
       WHERE x->'linea'->>'id_producto' = v_product::text
       ORDER BY (x->'linea'->>'numero_lote' = v_lote) DESC NULLS LAST LIMIT 1;
      SELECT * INTO v_doc FROM public.purchase_dte_documents WHERE id = v_carga.document_id;
    END IF;
    IF v_doc.id IS NULL AND v_rec.documento_numero IS NOT NULL THEN
      SELECT * INTO v_doc FROM public.purchase_dte_documents
       WHERE left(upper(codigo_generacion), 20) = upper(v_rec.documento_numero)
       ORDER BY id DESC LIMIT 1;
    END IF;
  ELSIF p_tipo = 'erroneo' THEN
    SELECT * INTO v_err FROM public.compra_renglon_erroneo WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró ese producto erróneo'; END IF;
    v_product := v_err.product_id;
    v_lote := v_err.numero_lote;
    IF v_err.erp_compra_id IS NOT NULL THEN
      SELECT * INTO v_rec FROM public.purchase_receipts
       WHERE erp_purchase_id = v_err.erp_compra_id ORDER BY id DESC LIMIT 1;
    END IF;
    SELECT * INTO v_carga FROM public.compra_carga WHERE id = v_err.compra_carga_id;
    IF v_carga.id IS NOT NULL THEN
      SELECT x INTO v_renglon FROM jsonb_array_elements(v_carga.revision->'renglones') x
       WHERE (x->>'renglon')::int = v_err.renglon LIMIT 1;
    END IF;
    SELECT * INTO v_doc FROM public.purchase_dte_documents WHERE id = v_err.document_id;
  ELSE
    RAISE EXCEPTION 'Tipo desconocido: %', p_tipo;
  END IF;

  v_branch := v_rec.branch_id;
  v_desde := coalesce(v_rec.fecha, v_carga.created_at::date, v_err.created_at::date, v_doc.fecha_emision);

  RETURN json_build_object(
    'tipo', p_tipo,
    'hoy', v_hoy,
    'desde', v_desde,
    'producto', (SELECT json_build_object('id', p.id, 'nombre', p.nombre,
                   'principio_activo', p.principio_activo, 'perecedero', p.perecedero)
                   FROM public.products p WHERE p.id = v_product),
    'recepcion', CASE WHEN v_rec.id IS NOT NULL THEN json_build_object(
                   'fecha', v_rec.fecha, 'proveedor', v_rec.proveedor,
                   'documento_tipo', v_rec.documento_tipo, 'documento_numero', v_rec.documento_numero,
                   'total', v_rec.total, 'iva', v_rec.iva) END,
    'item', CASE WHEN v_item.id IS NOT NULL THEN json_build_object(
                   'descripcion', v_item.descripcion, 'cantidad', v_item.cantidad,
                   'precio_unitario', v_item.precio_unitario, 'lote', v_item.lote,
                   'vence', v_item.fecha_vencimiento) END,
    'sucursal', (SELECT json_build_object('id', b.id, 'nombre', b.name, 'direccion', b.address,
                   'tipo', b.type, 'horario', b.weekly_hours)
                   FROM public.branches b WHERE b.id = v_branch),
    'documento', CASE WHEN v_doc.id IS NOT NULL THEN json_build_object(
                   'tipo_dte', v_doc.tipo_dte, 'numero_control', v_doc.numero_control,
                   'codigo_generacion', v_doc.codigo_generacion, 'sello', v_doc.sello_recibido,
                   'fecha_emision', v_doc.fecha_emision, 'recibido_at', v_doc.received_at,
                   'emisor_nombre', v_doc.emisor_nombre, 'emisor_nit', v_doc.emisor_nit,
                   'emisor_nrc', v_doc.emisor_nrc, 'total', v_doc.monto_total, 'iva', v_doc.total_iva,
                   'items_text', v_doc.items_text) END,
    'carga', CASE WHEN v_carga.id IS NOT NULL THEN json_build_object(
                   'creada_at', v_carga.created_at,
                   'por', (SELECT e.name FROM public.employees e WHERE e.id = v_carga.creado_por),
                   'renglones', jsonb_array_length(coalesce(v_carga.revision->'renglones', '[]'::jsonb)),
                   'renglon', v_renglon) END,
    'erroneo', CASE WHEN v_err.id IS NOT NULL THEN json_build_object(
                   'descripcion', v_err.descripcion, 'codigo_proveedor', v_err.codigo_proveedor,
                   'unidades', v_err.unidades, 'costo_unitario', v_err.costo_unitario,
                   'estado', v_err.estado, 'motivo', v_err.motivo, 'nota', v_err.nota,
                   'marcado_at', v_err.created_at,
                   'marcado_por', (SELECT e.name FROM public.employees e WHERE e.id = v_err.marcado_por),
                   'en_vencidos_at', v_err.en_vencidos_at, 'traslado', v_err.erp_traslado_id,
                   'salida', v_err.salida,
                   'nota_credito', coalesce(
                      (SELECT json_build_object('numero', n.numero_control, 'fecha', n.fecha_emision, 'total', n.monto_total)
                         FROM public.purchase_dte_documents n WHERE n.id = v_err.nota_credito_document_id),
                      (SELECT json_build_object('numero', np.numero, 'fecha', np.fecha, 'total', np.total)
                         FROM public.compra_nota_credito_papel np WHERE np.id = v_err.nota_papel_id))) END,
    -- Repartos de la misma compra a sucursales, con este producto.
    'repartos', (SELECT coalesce(json_agg(json_build_object(
                    'sucursal', b.name, 'estado', cr.estado, 'enviado_at', cr.enviado_at,
                    'recibido_at', cr.recibido_at, 'traslado', cr.erp_traslado_id,
                    'paquetes', (l->>'paquetes')::numeric, 'unidad', (l->>'unidad')::numeric,
                    'lote', l->>'numero_lote') ORDER BY cr.enviado_at), '[]'::json)
                   FROM public.compra_reparto cr
                   CROSS JOIN LATERAL jsonb_array_elements(cr.lineas) l
                   LEFT JOIN public.branches b ON b.id = cr.branch_id
                  WHERE v_carga.id IS NOT NULL AND cr.compra_carga_id = v_carga.id
                    AND (l->>'erp_product_id')::int = v_product),
    -- Traslados del producto desde la recepción. El sistema no guarda el lote
    -- del traslado: la pantalla lo dice. En un erróneo, sólo el suyo.
    'traslados', (SELECT coalesce(json_agg(json_build_object(
                    'fecha', t.fecha, 'traslado', t.id_traslado, 'destino', b.name,
                    'destino_erp', t.erp_sucursal_destino, 'cantidad', t.cantidad,
                    'presentacion', t.presentacion, 'unidad', t.unidad) ORDER BY t.fecha, t.id_traslado), '[]'::json)
                   FROM (SELECT * FROM public.traslados_erp_linea t0
                          WHERE t0.erp_product_id = v_product AND t0.fecha >= v_desde
                            AND (v_err.id IS NULL OR t0.id_traslado::text = v_err.erp_traslado_id)
                          ORDER BY t0.fecha LIMIT 200) t
                   LEFT JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = t.erp_sucursal_destino
                   LEFT JOIN public.branches b ON b.id = m.branch_id),
    -- Ventas de ESTE lote (no aplica al erróneo: su lote en inventario es genérico).
    'ventas', (SELECT coalesce(json_agg(json_build_object(
                  'fecha', v.fecha, 'sucursal', v.sucursal, 'cantidad', v.cantidad,
                  'presentacion', v.presentacion) ORDER BY v.fecha), '[]'::json)
                 FROM (SELECT s.fecha, b.name AS sucursal, si.presentacion, sum(si.cantidad) AS cantidad
                         FROM public.sales_invoice_items si
                         JOIN public.sales_invoices s ON s.id = si.invoice_id
                         LEFT JOIN public.branches b ON b.id = s.branch_id
                        WHERE v_err.id IS NULL AND v_lote IS NOT NULL
                          AND si.erp_product_id = v_product AND si.lote = v_lote
                          AND s.fecha >= v_desde AND public.venta_valida(s.estado)
                        GROUP BY s.fecha, b.name, si.presentacion
                        ORDER BY s.fecha LIMIT 500) v),
    'existencia', (SELECT coalesce(json_agg(json_build_object(
                     'sucursal', b.name, 'cantidad', l.cantidad, 'presentacion', l.presentacion,
                     'factor', l.factor, 'vencidos', l.is_vencidos, 'vence', l.fecha_vencimiento)), '[]'::json)
                     FROM public.v_inventario_lotes l
                     LEFT JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = l.erp_sucursal_id
                     LEFT JOIN public.branches b ON b.id = m.branch_id
                    WHERE v_err.id IS NULL AND v_lote IS NOT NULL
                      AND l.erp_product_id = v_product AND l.lote = v_lote AND l.cantidad <> 0),
    -- Bitácora de la sucursal donde se recibió: áreas que miden temperatura.
    'areas', (SELECT coalesce(json_agg(json_build_object(
                'id', a.id, 'nombre', a.nombre, 'tipo', a.tipo, 'franjas', a.franjas,
                'dias_semana', a.dias_semana, 'temp_min', a.temp_min, 'temp_max', a.temp_max,
                'hr_min', a.hr_min, 'hr_max', a.hr_max, 'mide_humedad', a.mide_humedad,
                'instrumento', a.instrumento, 'calibrado_el', a.calibrado_el,
                'calibrado_hasta', a.calibrado_hasta,
                'lecturas', (SELECT coalesce(json_agg(json_build_object(
                               'fecha', bl.fecha, 'franja', bl.franja, 'temperatura', bl.temperatura,
                               'humedad', bl.humedad, 'fuera_de_rango', bl.fuera_de_rango,
                               'accion_correctiva', bl.accion_correctiva,
                               'registrado_at', bl.registrado_at, 'tarde', bl.tarde,
                               'por', e.name) ORDER BY bl.fecha, bl.registrado_at), '[]'::json)
                               FROM public.bitacora_lecturas bl
                               LEFT JOIN public.employees e ON e.id = bl.registrado_por
                              WHERE bl.area_id = a.id AND bl.fecha BETWEEN v_desde AND v_hoy)
              ) ORDER BY (a.tipo = 'refrigerador'), a.id), '[]'::json)
                FROM public.bitacora_areas a
               WHERE a.branch_id = v_branch AND a.activa
                 AND jsonb_array_length(coalesce(a.franjas, '[]'::jsonb)) > 0),
    'feriados', (SELECT coalesce(json_agg(json_build_object('fecha', d::date, 'nombre', h.name) ORDER BY d), '[]'::json)
                   FROM generate_series(v_desde, v_hoy, interval '1 day') d
                   JOIN public.holidays h ON h.type = 'NATIONAL'
                    AND (h.holiday_date = d::date
                         OR (h.is_recurring AND extract(month FROM h.holiday_date) = extract(month FROM d)
                             AND extract(day FROM h.holiday_date) = extract(day FROM d))))
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trazabilidad_buscar(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.trazabilidad_informe(text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trazabilidad_buscar(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.trazabilidad_informe(text, bigint) TO authenticated, service_role;

-- 3. El módulo, para admin y para Compras y Logística (y la cuenta de QA).
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve)
SELECT r.id, 'trazabilidad', true, false, false
  FROM public.roles r
 WHERE r.id IN (2, 3, 11, 12, 13, 33)
   AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp
                    WHERE rp.role_id = r.id AND rp.module_key = 'trazabilidad');
