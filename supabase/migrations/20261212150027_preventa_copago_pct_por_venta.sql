SET lock_timeout = '5s';
-- Ola de la venta (3): el % del copago de Mapfre se elige por venta (20, 15 o 0)
-- con `p_copago_pct`. Sin él, todo sigue igual (el % de la ficha). Con 0 la venta
-- pasa a nombre del asegurado al precio de la aseguradora, sin copago, y la nota de la factura lleva la
-- leyenda para presentarla a la aseguradora. Parte de la definición VIVA.
-- Un parámetro más con DEFAULT crearía una sobrecarga ambigua: se reemplaza.
DROP FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint);
CREATE FUNCTION public.preventa_directa_preparar(p_employee uuid, p_branch bigint, p_customer bigint, p_documento text, p_nota text, p_lineas jsonb, p_preventa bigint DEFAULT NULL::bigint, p_motivo_precio text DEFAULT NULL::text, p_pago text DEFAULT 'contado'::text, p_puntos integer DEFAULT 0, p_total_esperado numeric DEFAULT NULL::numeric, p_asegurado bigint DEFAULT NULL::bigint, p_copago_pct numeric DEFAULT NULL::numeric)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  e public.employees; pv public.preventas; v_c json; v_erp int; v_id bigint; l json; v_err text;
  v_otro boolean; v_cli public.customers; v_total numeric; v_desc numeric := 0; v_pc json; v_canjeable numeric; v_copago numeric; v_aseg public.customers; v_cubre_tope numeric; v_cubre numeric;
  v_conv public.clientes_convenio; v_sin_copago boolean := false; v_leyenda text; v_precio_de bigint;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee AND status = 'ACTIVO';
  IF NOT FOUND OR NOT public.preventa_puede(p_employee, p_branch) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lineas) NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'Una preventa lleva de 1 a 30 productos.';
  END IF;
  IF (SELECT count(DISTINCT (x->>'producto_id') || '|' || coalesce(x->>'factor', '1')) FROM jsonb_array_elements(p_lineas) x)
     < jsonb_array_length(p_lineas) THEN
    RAISE EXCEPTION 'Un producto va una sola vez por presentación: súmale la cantidad.';
  END IF;
  -- Otro precio que el del cliente: sólo quien lo puede autorizar. Quien lo
  -- elige ES quien autoriza: queda en `enviada_por` y en el registro.
  v_otro := EXISTS (SELECT 1 FROM jsonb_array_elements(p_lineas) x WHERE nullif(x->>'lista', '') IS NOT NULL);
  IF v_otro AND NOT public.preventa_puede(p_employee, p_branch, 'can_approve') THEN
    RAISE EXCEPTION 'Otro precio que el del cliente necesita autorización.';
  END IF;
  IF p_pago NOT IN ('contado', 'tarjeta', 'transferencia', 'credito', 'cheque') THEN RAISE EXCEPTION 'Elige el tipo de pago.'; END IF;
  IF p_documento NOT IN ('consumidor_final', 'credito_fiscal') THEN RAISE EXCEPTION 'Elige el documento.'; END IF;
  -- El % del copago de Mapfre sale de la vista previa de SU sistema, venta por
  -- venta (usuario, 2026-12-11): 20, 15 o 0. Sin % se usa el de la ficha del
  -- convenio. Con 0 no hay copago: la venta es del asegurado, a su nombre, la
  -- paga él, y la factura lleva la leyenda para cobrarle a Mapfre. El precio
  -- sigue siendo SIEMPRE el de Mapfre, 4.º precio (usuario, 2026-12-12).
  IF p_copago_pct IS NOT NULL THEN
    IF p_asegurado IS NULL THEN RAISE EXCEPTION 'El %% del copago va con el asegurado.'; END IF;
    SELECT * INTO v_conv FROM public.clientes_convenio WHERE customer_id = p_customer;
    IF v_conv.copago_pct IS NULL THEN RAISE EXCEPTION 'Ese convenio no lleva copago.'; END IF;
    IF p_copago_pct NOT IN (0, 15, 20) THEN RAISE EXCEPTION 'El copago es de 20 %%, 15 %% o 0 %%.'; END IF;
    IF p_copago_pct = 0 THEN
      SELECT * INTO v_aseg FROM public.customers WHERE id = p_asegurado AND fusionada_en_id IS NULL;
      IF v_aseg.id IS NULL OR public.cliente_es_generico(v_aseg.id) THEN
        RAISE EXCEPTION 'Elige al asegurado del listado de clientes.';
      END IF;
      IF p_pago = 'credito' THEN RAISE EXCEPTION 'Con 0 %% la venta la paga el cliente: elige cómo paga.'; END IF;
      IF coalesce(p_puntos, 0) > 0 THEN RAISE EXCEPTION 'Con convenio no se canjean puntos.'; END IF;
      v_sin_copago := true;
      v_leyenda := 'Presente esta factura a ' || coalesce(nullif(btrim(v_conv.nombre), ''), 'la aseguradora') || ' para su descuento.';
      v_precio_de := p_customer;
      p_customer := p_asegurado;
      p_asegurado := NULL;
    END IF;
  END IF;
  SELECT * INTO v_cli FROM public.customers WHERE id = p_customer;
  IF p_pago = 'credito' AND public.cliente_es_generico(p_customer) THEN
    RAISE EXCEPTION 'El crédito necesita un cliente con sus datos.';
  END IF;
  IF p_documento = 'credito_fiscal' AND (v_cli.id IS NULL OR nullif(btrim(v_cli.nrc), '') IS NULL OR nullif(btrim(v_cli.nit), '') IS NULL) THEN
    RAISE EXCEPTION 'El crédito fiscal necesita un cliente con NIT y NRC: complétale los datos.';
  END IF;

  v_c := public.preventa_cotizar(p_branch, coalesce(v_precio_de, p_customer), p_lineas);
  FOR l IN SELECT * FROM json_array_elements(v_c->'lineas') LOOP
    v_err := l->>'error';
    IF v_err IS NOT NULL THEN RAISE EXCEPTION '«%»: %', coalesce(l->>'nombre', l->>'producto_id'), v_err; END IF;
    -- Un cobro con monto cambia el precio en la ficha del producto: sólo los
    -- 4 cargos admin, sólo con crédito fiscal (así se cobra) y una sola vez.
    IF coalesce((l->>'cobro_con_monto')::boolean, false) THEN
      IF e.role_id IS NULL OR e.role_id NOT IN (2, 3, 11, 13) THEN
        RAISE EXCEPTION '«%» sólo lo cobra administración.', l->>'nombre';
      END IF;
      IF p_documento <> 'credito_fiscal' THEN
        RAISE EXCEPTION '«%» va con crédito fiscal.', l->>'nombre';
      END IF;
      IF (l->>'cantidad')::int <> 1 THEN
        RAISE EXCEPTION '«%» va con cantidad 1: el monto ya es el total.', l->>'nombre';
      END IF;
    END IF;
  END LOOP;

  -- Descuento por puntos (2026-11-16): $0.01 por punto, como en caja. Se
  -- descuenta del saldo cuando la factura llega (`puntos_barrer_canjes`), así
  -- que acá se comprueba que alcance contando lo que ya apartaron otras
  -- preventas en caja, y que la venta no quede bajo el mínimo a pagar.
  v_total := (SELECT coalesce(sum((x->>'subtotal')::numeric), 0) FROM json_array_elements(v_c->'lineas') x);
  -- Copago de un convenio (Mapfre, memo REF-028-10-2025 §9; usuario
  -- 2026-12-11): la factura queda en lo que paga la aseguradora y lo que paga
  -- el asegurado va como el renglón de descuento de puntos (-999). El monto
  -- SALE DE LA VENTA —el % del convenio sobre el total al precio del
  -- convenio— y se calcula AQUÍ, nunca lo que mande la pantalla. No toca el
  -- libro de puntos: la ficha de convenio no acumula ni canjea
  -- (`puntos_registrar_canje` → 'ninguna').
  -- Convenio que cubre un monto (Diócesis, usuario 2026-12-11): la factura va
  -- COMPLETA a crédito; el convenio cubre hasta `cubre_monto` POR FACTURA y la
  -- persona paga el resto al momento (en el cobro, un mixto: crédito + su
  -- forma). Nada baja del total: sin renglón -999.
  IF p_asegurado IS NOT NULL THEN
    SELECT cc.copago_pct, cc.cubre_monto INTO v_copago, v_cubre_tope FROM public.clientes_convenio cc WHERE cc.customer_id = p_customer;
    IF v_copago IS NULL AND v_cubre_tope IS NULL THEN RAISE EXCEPTION 'Ese cliente no tiene convenio con beneficiario.'; END IF;
    SELECT * INTO v_aseg FROM public.customers WHERE id = p_asegurado AND fusionada_en_id IS NULL;
    IF v_aseg.id IS NULL OR public.cliente_es_generico(v_aseg.id) THEN
      RAISE EXCEPTION 'Elige al asegurado del listado de clientes.';
    END IF;
    IF coalesce(p_puntos, 0) > 0 THEN RAISE EXCEPTION 'Con convenio no se canjean puntos: el copago se calcula solo.'; END IF;
    IF p_pago <> 'credito' THEN RAISE EXCEPTION 'La venta a un convenio va a crédito.'; END IF;
    IF v_copago IS NOT NULL THEN
      v_copago := coalesce(p_copago_pct, v_copago);
      v_desc := round(v_total * v_copago / 100, 2);
    ELSE
      v_cubre := least(v_cubre_tope, v_total);
    END IF;
  END IF;
  IF coalesce(p_puntos, 0) > 0 THEN
    v_pc := public.preventa_puntos_del_cliente(p_customer, p_preventa);
    IF NOT coalesce((v_pc->>'puede_canjear')::boolean, false) THEN
      RAISE EXCEPTION 'Este cliente no puede canjear puntos.';
    END IF;
    IF p_puntos < (v_pc->>'minimo_canje')::int THEN
      RAISE EXCEPTION 'Se canjean como mínimo % puntos.', v_pc->>'minimo_canje';
    END IF;
    IF p_puntos > (v_pc->>'tope')::int THEN RAISE EXCEPTION 'Se canjean como máximo % puntos por venta.', v_pc->>'tope'; END IF;
    IF p_puntos > (v_pc->>'disponibles')::int THEN
      RAISE EXCEPTION 'El cliente tiene % puntos disponibles y se piden %.', v_pc->>'disponibles', p_puntos;
    END IF;
    v_desc := round(p_puntos * 0.01, 2);
    -- Cláusula 6 (2026-12-11): los puntos sólo pagan productos de categorías que
    -- canjean (no Conveniencia ni Recargas de Saldo). El tope es su subtotal.
    v_canjeable := (SELECT coalesce(sum((x->>'subtotal')::numeric), 0) FROM json_array_elements(v_c->'lineas') x
                     WHERE coalesce((x->>'canjea_puntos')::boolean, true));
    IF v_desc > v_canjeable THEN
      RAISE EXCEPTION 'Los puntos sólo pagan los productos que canjean: hasta $% (% puntos) en esta venta.',
        to_char(v_canjeable, 'FM999990.00'), floor(v_canjeable * 100)::int;
    END IF;
    IF v_total - v_desc < public.puntos_minimo_a_pagar((now() AT TIME ZONE 'America/El_Salvador')::date) THEN
      RAISE EXCEPTION 'Con ese canje la venta queda bajo el mínimo a pagar ($%).',
        to_char(public.puntos_minimo_a_pagar((now() AT TIME ZONE 'America/El_Salvador')::date), 'FM0.00');
    END IF;
  END IF;
  -- Lo que vio quien vende tiene que ser lo que se manda (2026-11-16).
  IF p_total_esperado IS NOT NULL AND abs(greatest(v_total - v_desc, 0) - p_total_esperado) > 0.005 THEN
    RAISE EXCEPTION 'El total cambió de $% a $% desde que lo viste. Revisa la venta y envía de nuevo.',
      to_char(p_total_esperado, 'FM999990.00'), to_char(greatest(v_total - v_desc, 0), 'FM999990.00');
  END IF;

  SELECT erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map WHERE branch_id = p_branch AND NOT es_bodega;
  IF v_erp IS NULL THEN RAISE EXCEPTION 'Esa sucursal no factura en la caja.'; END IF;

  IF p_preventa IS NOT NULL THEN
    SELECT * INTO pv FROM public.preventas WHERE id = p_preventa FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Esa preventa no existe.'; END IF;
    IF pv.branch_id <> p_branch THEN RAISE EXCEPTION 'Esa preventa es de otra sucursal.'; END IF;
    IF pv.origen <> 'directa' THEN RAISE EXCEPTION 'Esa preventa es de una reserva: se corrige desde Reservas.'; END IF;
    IF pv.estado <> 'viva' OR pv.externo_id IS NULL THEN
      RAISE EXCEPTION 'Esa preventa ya no está en caja (%).', pv.estado;
    END IF;
    IF EXISTS (SELECT 1 FROM public.sales_invoices si WHERE si.erp_invoice_id = pv.externo_id AND si.branch_id = pv.branch_id) THEN
      RAISE EXCEPTION 'Esa preventa ya se facturó: no se puede corregir.';
    END IF;
    -- Si la corrección no llega a caja, `preventa_registrar` vuelve a esto.
    UPDATE public.preventas SET estado = 'enviando', customer_id = p_customer, enviada_por = p_employee,
           correccion_previa = jsonb_build_object('customer_id', pv.customer_id, 'enviada_por', pv.enviada_por),
           corregida_veces = corregida_veces + 1, error = NULL, updated_at = now()
     WHERE id = pv.id;
    v_id := pv.id;
  ELSE
    INSERT INTO public.preventas (branch_id, customer_id, reservas_ids, enviada_por, origen)
    VALUES (p_branch, p_customer, '{}', p_employee, 'directa') RETURNING id INTO v_id;
  END IF;

  RETURN json_build_object(
    'preventa_id', v_id, 'erp_sucursal', v_erp, 'branch_id', p_branch,
    'codigo', 'V-' || lpad(v_id::text, 6, '0'), 'tipo', 'directa',
    'externo_id', pv.externo_id, 'externo_ref', pv.externo_ref,
    'documento', p_documento, 'pago', p_pago, 'puntos', coalesce(p_puntos, 0), 'descuento_puntos', v_desc,
    'copago', CASE WHEN v_copago IS NOT NULL THEN json_build_object('pct', v_copago, 'monto', v_desc) END,
    'convenio', CASE WHEN v_cubre IS NOT NULL THEN json_build_object('cubre', v_cubre, 'tope', v_cubre_tope, 'paga_persona', greatest(v_total - v_cubre, 0)) END,
    'asegurado', CASE WHEN v_aseg.id IS NOT NULL THEN json_build_object('id', v_aseg.id, 'erp_id', v_aseg.erp_id, 'name', v_aseg.name) END, 'nota', CASE WHEN v_sin_copago THEN left(v_leyenda, 60) ELSE left(btrim(coalesce(p_nota, '')), 60) END,
    'convenio_sin_copago', CASE WHEN v_sin_copago THEN json_build_object('convenio', v_conv.nombre, 'pct', 0, 'leyenda', v_leyenda) END,
    'motivo_precio', CASE WHEN v_otro THEN coalesce(nullif(btrim(p_motivo_precio), ''), 'autorizado por quien vende') END,
    'cliente', CASE WHEN v_cli.id IS NOT NULL THEN json_build_object('erp_id', v_cli.erp_id, 'name', v_cli.name) END,
    'vendedor', json_build_object('code', e.code, 'role_id', e.role_id),
    'pagado', 0, 'falta_pagar', NULL,
    'renglones', (SELECT json_agg(json_build_object(
        'reserva_id', NULL, 'producto_id', x->'producto_id', 'nombre', x->>'nombre', 'cantidad', x->'cantidad',
        'factor', x->'factor', 'precio_unitario', x->'precio', 'precio_normal', x->'precio_regular',
        'lista_precio', x->>'lista', 'lista_autorizada', x->>'lista_pedida', 'id_presentacion', x->'id_presentacion',
        'cobro_con_monto', coalesce((x->>'cobro_con_monto')::boolean, false)))
      FROM json_array_elements(v_c->'lineas') x));
END $function$;
REVOKE EXECUTE ON FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint, numeric) TO service_role;
