-- Convenio que cubre un monto (Diócesis de Chalatenango, usuario 2026-12-11,
-- vía Integración): se elige a la persona como en Mapfre, precio Mayoreo
-- (lista 'clinica'), la factura sale COMPLETA a nombre de la Diócesis a
-- crédito, y la Diócesis cubre hasta $30 POR FACTURA (tope: con una venta de
-- $20 cubre $20). La persona paga el resto al momento. El tope mensual por
-- persona queda abierto (sin respuesta del usuario).
-- Partido de las definiciones vivas de preventa_directa_preparar y
-- preventa_cliente (2026-12-11).
SET lock_timeout = '5s';

ALTER TABLE public.clientes_convenio ADD COLUMN IF NOT EXISTS cubre_monto numeric(12,2);
ALTER TABLE public.clientes_convenio DROP CONSTRAINT IF EXISTS clientes_convenio_cubre_monto_check;
ALTER TABLE public.clientes_convenio ADD CONSTRAINT clientes_convenio_cubre_monto_check
  CHECK (cubre_monto IS NULL OR cubre_monto > 0);
ALTER TABLE public.clientes_convenio DROP CONSTRAINT IF EXISTS clientes_convenio_copago_o_cubre;
ALTER TABLE public.clientes_convenio ADD CONSTRAINT clientes_convenio_copago_o_cubre
  CHECK (copago_pct IS NULL OR cubre_monto IS NULL);

UPDATE public.clientes_convenio SET cubre_monto = 30, lista = 'clinica'
 WHERE customer_id = 21092 AND (cubre_monto IS DISTINCT FROM 30 OR lista IS DISTINCT FROM 'clinica');

CREATE OR REPLACE FUNCTION public.preventa_directa_preparar(p_employee uuid, p_branch bigint, p_customer bigint, p_documento text, p_nota text, p_lineas jsonb, p_preventa bigint DEFAULT NULL::bigint, p_motivo_precio text DEFAULT NULL::text, p_pago text DEFAULT 'contado'::text, p_puntos integer DEFAULT 0, p_total_esperado numeric DEFAULT NULL::numeric, p_asegurado bigint DEFAULT NULL::bigint)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  e public.employees; pv public.preventas; v_c json; v_erp int; v_id bigint; l json; v_err text;
  v_otro boolean; v_cli public.customers; v_total numeric; v_desc numeric := 0; v_pc json; v_canjeable numeric; v_copago numeric; v_aseg public.customers; v_cubre_tope numeric; v_cubre numeric;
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
  SELECT * INTO v_cli FROM public.customers WHERE id = p_customer;
  IF p_pago = 'credito' AND public.cliente_es_generico(p_customer) THEN
    RAISE EXCEPTION 'El crédito necesita un cliente con sus datos.';
  END IF;
  IF p_documento = 'credito_fiscal' AND (v_cli.id IS NULL OR nullif(btrim(v_cli.nrc), '') IS NULL OR nullif(btrim(v_cli.nit), '') IS NULL) THEN
    RAISE EXCEPTION 'El crédito fiscal necesita un cliente con NIT y NRC: complétale los datos.';
  END IF;

  v_c := public.preventa_cotizar(p_branch, p_customer, p_lineas);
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
    'asegurado', CASE WHEN v_aseg.id IS NOT NULL THEN json_build_object('id', v_aseg.id, 'erp_id', v_aseg.erp_id, 'name', v_aseg.name) END, 'nota', left(btrim(coalesce(p_nota, '')), 60),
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

CREATE OR REPLACE FUNCTION public.preventa_cliente(p_branch bigint, p_customer bigint)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c public.customers; v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_prog text; v_compra numeric; v_nivel_nombre text; v_ult record; v_foto text; v_ultimas json; v_frecuentes json;
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM public.customers WHERE id = p_customer;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_prog := CASE
    WHEN public.es_cliente_mostrador(c.name, c.erp_id) THEN 'mostrador'
    WHEN c.tipo_persona IS NOT DISTINCT FROM 'juridica' THEN 'empresa'
    WHEN NOT coalesce(c.acumula_puntos, true) OR c.acepta_programa_puntos IS NOT DISTINCT FROM false THEN 'fuera'
    WHEN EXISTS (SELECT 1 FROM public.clientes_mayoristas cm WHERE cm.customer_id = c.id AND cm.estado = 'aprobado') THEN 'mayorista'
    ELSE 'socio' END;
  IF v_prog IN ('socio', 'mayorista') THEN
    v_compra := public.puntos_compra_12m(c.id, v_hoy, NULL);
    SELECT n.nombre INTO v_nivel_nombre FROM public.puntos_nivel_de(v_compra, v_hoy) n;
  END IF;
  SELECT si.fecha, si.total, b.name AS sucursal INTO v_ult
    FROM public.sales_invoices si LEFT JOIN public.branches b ON b.id = si.branch_id
   WHERE si.customer_id = c.id AND public.venta_valida(si.estado)
   ORDER BY si.fecha DESC, si.id DESC LIMIT 1;
  -- La foto que el cliente subió desde la app (si el equipo no la quitó).
  SELECT ruta INTO v_foto FROM public.app_cliente_fotos WHERE customer_id = c.id AND quitada_at IS NULL;
  IF v_prog <> 'mostrador' AND NOT public.cliente_es_generico(c.id) THEN
    SELECT coalesce(json_agg(u ORDER BY u.fecha DESC, u.id DESC), '[]'::json) INTO v_ultimas FROM (
      SELECT si.id, si.fecha, si.total, si.tipo_documento, b.name AS sucursal,
             (SELECT coalesce(json_agg(json_build_object(
                       'producto_id', it.erp_product_id, 'nombre', coalesce(p.nombre, it.descripcion),
                       'cantidad', it.cantidad, 'presentacion', it.presentacion, 'factor', it.factor_unidades, 'total', it.total_linea,
                       'foto_url', p.foto_url, 'activo', coalesce(p.activo, true)) ORDER BY it.linea_num), '[]'::json)
                FROM public.sales_invoice_items it LEFT JOIN public.products p ON p.id = it.erp_product_id
               WHERE it.invoice_id = si.id) AS productos
        FROM public.sales_invoices si LEFT JOIN public.branches b ON b.id = si.branch_id
       WHERE si.customer_id = c.id AND public.venta_valida(si.estado)
       ORDER BY si.fecha DESC, si.hora DESC NULLS LAST, si.id DESC LIMIT 5) u;
    SELECT coalesce(json_agg(f ORDER BY f.veces DESC, f.ultima DESC), '[]'::json) INTO v_frecuentes FROM (
      SELECT it.erp_product_id AS producto_id, max(p.nombre) AS nombre, max(p.foto_url) AS foto_url,
             count(DISTINCT si.id) AS veces, max(si.fecha) AS ultima
        -- Sus 200 compras más recientes del año: acota al cliente de miles
        -- de facturas (una clínica) sin cambiar nada para el resto.
        FROM (SELECT x.id, x.fecha FROM public.sales_invoices x
               WHERE x.customer_id = c.id AND public.venta_valida(x.estado) AND x.fecha >= v_hoy - 365
               ORDER BY x.fecha DESC LIMIT 200) si
        JOIN public.sales_invoice_items it ON it.invoice_id = si.id
        JOIN public.products p ON p.id = it.erp_product_id AND coalesce(p.activo, true)
       GROUP BY it.erp_product_id
       ORDER BY count(DISTINCT si.id) DESC, max(si.fecha) DESC LIMIT 6) f;
  END IF;
  RETURN json_build_object(
    'id', c.id, 'foto_ruta', v_foto, 'name', c.name, 'categoria', c.categoria, 'tipo_persona', c.tipo_persona,
    'nit', c.nit, 'dui', c.dui, 'nrc', c.nrc, 'giro', c.giro, 'phone', c.phone, 'email', c.email,
    'direccion', c.direccion, 'erp_id', c.erp_id,
    'lista', public.lista_de_precio_del_cliente(c.id), 'generico', public.cliente_es_generico(c.id),
    'empleado', public.cliente_es_empleado(c.id), 'mayorista', public.mayorista_de(c.id),
    'programa', v_prog,
    -- Convenio (2026-12-11): siempre a crédito, aunque tenga algo vencido.
    'convenio', public.cliente_tiene_convenio(c.id),
    -- El % que paga el asegurado de un convenio con copago (Mapfre: 20).
    'copago_pct', (SELECT cc.copago_pct FROM public.clientes_convenio cc WHERE cc.customer_id = c.id),
    'cubre_monto', (SELECT cc.cubre_monto FROM public.clientes_convenio cc WHERE cc.customer_id = c.id),
    'rango', CASE WHEN v_prog = 'mayorista' THEN public.mayorista_rango(c.id) END,
    'nivel', v_nivel_nombre, 'compra_12m', round(v_compra, 2),
    'puntos', public.preventa_puntos_del_cliente(c.id),
    -- Saldos a favor vigentes (2026-11-21): de la ficha o de su cuenta unida.
    -- Usarlo pide confirmar al titular (`reserva_usar_saldo_favor`).
    'saldos_favor', (SELECT coalesce(json_agg(json_build_object('id', r.id, 'codigo', coalesce(r.pedido, 'R-' || lpad(r.id::text, 6, '0')),
                        'monto', r.saldo_favor, 'vence', r.saldo_favor_vence) ORDER BY r.saldo_favor_vence, r.id), '[]'::json)
                       FROM public.app_reservas r
                      WHERE r.customer_id = c.id
                        AND coalesce(r.saldo_favor, 0) > 0 AND r.saldo_favor_usado_at IS NULL AND r.saldo_favor_devuelto_at IS NULL
                        AND r.devolucion_pedida_at IS NULL AND r.saldo_favor_vence >= v_hoy),
    'minimo_a_pagar', public.puntos_minimo_a_pagar(v_hoy),
    'ultima_compra', CASE WHEN v_ult.fecha IS NOT NULL THEN
       json_build_object('fecha', v_ult.fecha, 'total', v_ult.total, 'sucursal', v_ult.sucursal) END,
    'retencion_pct', c.retencion_pct, 'credito', public.preventa_credito_del_cliente(c.id), 'ultimas_compras', coalesce(v_ultimas, '[]'::json), 'frecuentes', coalesce(v_frecuentes, '[]'::json));
END $function$;
