SET lock_timeout = '5s';

-- 1. La preventa tampoco se anula ni se corrige MIENTRAS se cobra (revisión
--    del 2026-12-17): con el cobro del kiosco en 'cobrando' la tarjeta puede
--    estar pasando, y anularla en ese momento dejaba un cobro sin venta. Un
--    cobro abandonado en 'cobrando' deja de frenar a los 15 minutos sin moverse.
--
-- 2. El aviso de una reposición de abono: cuando en la caja hay un abono que
--    PODRÍA ser la reposición pero no se puede saber (dos candidatos, o uno
--    sin documento pasada la media hora), no dice «abónalo a mano» —serían
--    dos abonos—: pide revisar y cerrarlo en Cuentas por cobrar.
CREATE OR REPLACE FUNCTION public.preventa_anular(p_employee uuid, p_id bigint, p_paso text DEFAULT 'revisar'::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE pv public.preventas;
BEGIN
  SELECT * INTO pv FROM public.preventas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa preventa no existe.'; END IF;
  IF NOT public.preventa_puede(p_employee, pv.branch_id) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF pv.origen <> 'directa' THEN RAISE EXCEPTION 'Esa preventa es de una reserva: se maneja desde Reservas.'; END IF;
  IF pv.estado NOT IN ('viva', 'fallida', 'sin_enlace') THEN RAISE EXCEPTION 'Esa preventa ya está %.', pv.estado; END IF;
  IF pv.externo_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.sales_invoices si WHERE si.erp_invoice_id = pv.externo_id AND si.branch_id = pv.branch_id) THEN
    RAISE EXCEPTION 'Esa preventa ya se facturó: no se puede anular.';
  END IF;
  -- Cobrada desde el kiosco y todavía 'viva' hasta que llegue la factura: no
  -- se anula (revisión del 2026-12-17). Mismo criterio que `cobrada_at`.
  IF EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros k
              WHERE k.preventa_id = pv.id AND k.estado <> 'cobrando') THEN
    RAISE EXCEPTION 'Esa preventa ya se cobró: no se puede anular.';
  END IF;
  -- Y tampoco mientras se está cobrando (la tarjeta puede estar pasando). Un
  -- cobro abandonado no la traba para siempre: a los 15 minutos sin moverse
  -- se deja anular.
  IF EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros k
              WHERE k.preventa_id = pv.id AND k.estado = 'cobrando'
                AND k.updated_at > now() - interval '15 minutes') THEN
    RAISE EXCEPTION 'Esa preventa se está cobrando ahora: no se puede anular.';
  END IF;
  IF p_paso = 'revisar' THEN
    RETURN json_build_object('id', pv.id, 'externo_id', pv.externo_id, 'branch_id', pv.branch_id,
      'estado', pv.estado, 'referencia', pv.externo_ref,
      'erp_sucursal', (SELECT erp_sucursal_id FROM public.erp_sucursal_map WHERE branch_id = pv.branch_id AND NOT es_bodega),
      'vendedor', pv.vendedor_codigo,
      'productos', (SELECT json_agg((r->>'producto_id')::int) FROM jsonb_array_elements(coalesce(pv.venta->'renglones', '[]')) r));
  END IF;
  UPDATE public.preventas SET estado = 'descartada', anulada_por = p_employee, anulada_at = now(), updated_at = now()
   WHERE id = pv.id;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, branch_id, source)
  VALUES (p_employee, 'PREVENTA_ANULADA', pv.id::text,
          jsonb_build_object('preventa', pv.id, 'externo_id', pv.externo_id, 'referencia', pv.externo_ref, 'total', pv.total),
          pv.branch_id, 'ADMIN_PANEL');
  RETURN json_build_object('id', pv.id, 'estado', 'descartada');
END $function$;

CREATE OR REPLACE FUNCTION public.preventa_directa_preparar(p_employee uuid, p_branch bigint, p_customer bigint, p_documento text, p_nota text, p_lineas jsonb, p_preventa bigint DEFAULT NULL::bigint, p_motivo_precio text DEFAULT NULL::text, p_pago text DEFAULT 'contado'::text, p_puntos integer DEFAULT 0, p_total_esperado numeric DEFAULT NULL::numeric, p_asegurado bigint DEFAULT NULL::bigint, p_copago_pct numeric DEFAULT NULL::numeric, p_medico bigint DEFAULT NULL::bigint, p_beneficiario bigint DEFAULT NULL::bigint)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  e public.employees; pv public.preventas; v_c json; v_erp int; v_id bigint; l json; v_err text;
  v_otro boolean; v_cli public.customers; v_total numeric; v_desc numeric := 0; v_pc json; v_canjeable numeric; v_copago numeric; v_aseg public.customers; v_cubre_tope numeric; v_cubre numeric;
  v_conv public.clientes_convenio; v_sin_copago boolean := false; v_leyenda text; v_precio_de bigint; v_med public.medicos; v_ben public.convenio_beneficiarios;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee AND status = 'ACTIVO';
  IF NOT FOUND OR NOT public.preventa_puede(p_employee, p_branch) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  -- Con turno hoy, sin la entrada marcada no se vende (2026-12-14).
  PERFORM public.asistencia_exigir_entrada(p_employee, 'preventa');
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
  IF p_beneficiario IS NOT NULL AND p_asegurado IS NULL THEN
    RAISE EXCEPTION 'El beneficiario va con la persona del convenio.';
  END IF;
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
      IF p_beneficiario IS NOT NULL THEN RAISE EXCEPTION 'Con 0 %% la venta es del cliente: sin beneficiario.'; END IF;
    END IF;
  END IF;
  SELECT * INTO v_cli FROM public.customers WHERE id = p_customer;
  IF p_pago = 'credito' AND public.cliente_es_generico(p_customer) THEN
    RAISE EXCEPTION 'El crédito necesita un cliente con sus datos.';
  END IF;
  IF p_documento = 'credito_fiscal' AND (v_cli.id IS NULL OR nullif(btrim(v_cli.nrc), '') IS NULL OR nullif(btrim(v_cli.nit), '') IS NULL) THEN
    RAISE EXCEPTION 'El crédito fiscal necesita un cliente con NIT y NRC: complétale los datos.';
  END IF;

  -- Ola de la venta (9, usuario 2026-12-11): lo que se vende bajo receta
  -- (decisión del usuario 2026-12-12: SÓLO lo que el producto marca bajo receta,
  -- es_antibiotico o requiere_receta; no por principio ni por libro) lleva el médico que recetó. Se
  -- elige del registro (`buscar_o_crear_medico`); se guarda con la venta y la
  -- bitácora lo recibe al completar el renglón. Se exige cuando la fila
  -- `preventa_medico_libro` de security_config está en 'exigir'.
  IF p_medico IS NOT NULL THEN
    SELECT * INTO v_med FROM public.medicos WHERE id = p_medico;
    IF v_med.id IS NULL THEN RAISE EXCEPTION 'Elige al médico del registro.'; END IF;
  ELSIF public.sec_exige('preventa_medico_libro') AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_lineas) x
        JOIN public.products p ON p.id = (x->>'producto_id')::int
       WHERE coalesce(p.es_antibiotico, false) OR coalesce(p.requiere_receta, false)) THEN
    RAISE EXCEPTION 'Falta el médico que recetó.';
  END IF;

  v_c := public.preventa_cotizar(p_branch, coalesce(v_precio_de, p_customer), p_lineas);
  FOR l IN SELECT * FROM json_array_elements(v_c->'lineas') LOOP
    v_err := l->>'error';
    IF v_err IS NOT NULL THEN RAISE EXCEPTION '«%»: %', coalesce(l->>'nombre', l->>'producto_id'), v_err; END IF;
    -- Ola de la venta (1): sin viñeta elegida no se envía, cuando se exige.
    IF NOT coalesce((l->>'precio_elegido')::boolean, true) AND public.sec_exige('preventa_vineta_elegida') THEN
      RAISE EXCEPTION '«%»: elige la viñeta.', coalesce(l->>'nombre', l->>'producto_id');
    END IF;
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
    -- Ola de la venta (5): el beneficiario (normalmente un niño, con el nombre
    -- de la receta) es de ESE convenio y de ESA persona.
    IF p_beneficiario IS NOT NULL THEN
      SELECT * INTO v_ben FROM public.convenio_beneficiarios
       WHERE id = p_beneficiario AND convenio_customer_id = p_customer AND titular_customer_id = v_aseg.id AND activo;
      IF v_ben.id IS NULL THEN RAISE EXCEPTION 'Ese beneficiario no es de esta persona en este convenio.'; END IF;
    ELSIF v_cubre_tope IS NOT NULL AND public.sec_exige('preventa_beneficiario_convenio') THEN
      RAISE EXCEPTION 'Elige el beneficiario según la receta.';
    END IF;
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
    -- Cobrada desde el kiosco y todavía 'viva': no se corrige (2026-12-17).
    IF EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros k
                WHERE k.preventa_id = pv.id AND k.estado <> 'cobrando') THEN
      RAISE EXCEPTION 'Esa preventa ya se cobró: no se puede corregir.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros k
                WHERE k.preventa_id = pv.id AND k.estado = 'cobrando'
                  AND k.updated_at > now() - interval '15 minutes') THEN
      RAISE EXCEPTION 'Esa preventa se está cobrando ahora: no se puede corregir.';
    END IF;
    -- Si la corrección no llega a caja, `preventa_registrar` vuelve a esto.
    UPDATE public.preventas SET estado = 'enviando', customer_id = p_customer, enviada_por = p_employee, medico_id = p_medico, beneficiario_id = p_beneficiario,
           correccion_previa = jsonb_build_object('customer_id', pv.customer_id, 'enviada_por', pv.enviada_por),
           corregida_veces = corregida_veces + 1, error = NULL, updated_at = now()
     WHERE id = pv.id;
    v_id := pv.id;
  ELSE
    INSERT INTO public.preventas (branch_id, customer_id, reservas_ids, enviada_por, origen, medico_id, beneficiario_id)
    VALUES (p_branch, p_customer, '{}', p_employee, 'directa', p_medico, p_beneficiario) RETURNING id INTO v_id;
  END IF;

  RETURN json_build_object(
    'preventa_id', v_id, 'erp_sucursal', v_erp, 'branch_id', p_branch,
    'codigo', 'V-' || lpad(v_id::text, 6, '0'), 'tipo', 'directa',
    'externo_id', pv.externo_id, 'externo_ref', pv.externo_ref,
    'documento', p_documento, 'pago', p_pago, 'puntos', coalesce(p_puntos, 0), 'descuento_puntos', v_desc,
    'copago', CASE WHEN v_copago IS NOT NULL THEN json_build_object('pct', v_copago, 'monto', v_desc) END,
    'convenio', CASE WHEN v_cubre IS NOT NULL THEN json_build_object('cubre', v_cubre, 'tope', v_cubre_tope, 'paga_persona', greatest(v_total - v_cubre, 0)) END,
    'asegurado', CASE WHEN v_aseg.id IS NOT NULL THEN json_build_object('id', v_aseg.id, 'erp_id', v_aseg.erp_id, 'name', v_aseg.name) END, 'nota', CASE WHEN v_sin_copago THEN left(v_leyenda, 60) ELSE left(btrim(coalesce(p_nota, '')), 60) END,
    'medico', CASE WHEN v_med.id IS NOT NULL THEN json_build_object('id', v_med.id, 'nombre', v_med.nombre, 'junta', v_med.junta, 'numero_junta', v_med.numero_junta) END,
    'beneficiario', CASE WHEN v_ben.id IS NOT NULL THEN json_build_object('id', v_ben.id, 'nombre', v_ben.nombre) END,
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

CREATE OR REPLACE FUNCTION public.avisar_abonos_por_reponer()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    r       record;
    v_dest  uuid[];
    v_n     integer := 0;
BEGIN
    FOR r IN
        SELECT p.id, p.branch_id, p.credito_erp, p.monto, p.forma, p.ultimo_error,
               p.datos->>'cliente' AS cliente, b.name AS sala
          FROM public.creditos_abonos_por_reponer p
          LEFT JOIN public.branches b ON b.id = p.branch_id
         WHERE p.repuesto_at IS NULL AND p.avisado_at IS NULL
           AND p.created_at < now() - interval '30 minutes'
           -- Ya entró en la caja y sólo falta anotarlo: lo termina el reintento.
           AND p.erp_abono_id IS NULL
           -- Ya lo cerró una persona (`cerrar_reposicion`).
           AND p.cerrado_at IS NULL
         ORDER BY p.created_at
           FOR UPDATE OF p SKIP LOCKED
    LOOP
        IF v_dest IS NULL THEN
            SELECT coalesce(array_agg(DISTINCT e.id), '{}') INTO v_dest
              FROM public.employees e
             WHERE e.status = 'ACTIVO' AND coalesce(e.tipo_ficha, 'empleado') = 'empleado'
               AND EXISTS (SELECT 1 FROM public.role_permissions rp
                            WHERE rp.role_id = ANY (public.roles_efectivos_de(e.id))
                              AND rp.module_key = 'requests_cuentas_por_cobrar'
                              AND rp.can_approve);
        END IF;
        IF coalesce(array_length(v_dest, 1), 0) > 0 THEN
            PERFORM public.notify_employees(
                v_dest, 'SYSTEM',
                CASE WHEN r.ultimo_error LIKE 'Hay%abono en la caja que podría ser el corregido%'
                     THEN 'Revisa un abono corregido en ' || coalesce(r.sala, 'una sucursal')
                     ELSE 'Un abono corregido no entró en ' || coalesce(r.sala, 'una sucursal') END,
                'Crédito n.º ' || r.credito_erp || coalesce(' de ' || nullif(r.cliente, ''), '')
                  || CASE WHEN r.ultimo_error LIKE 'Hay%abono en la caja que podría ser el corregido%'
                     THEN ': se borró el abono viejo y en la caja hay un abono de $'
                          || to_char(r.monto, 'FM999,990.00') || ' (' || r.forma || ') que podría ser el nuevo u otro cobro. '
                          || 'Revisa en la caja si el nuevo ya entró antes de abonar nada, y ciérralo en Cuentas por cobrar.'
                     ELSE ': se borró el abono viejo y el nuevo de $' || to_char(r.monto, 'FM999,990.00')
                          || ' (' || r.forma || ') no entró. El crédito quedó debiendo de más. '
                          || 'Hay que abonarlo a mano en la caja.' END,
                '/cuentas-por-cobrar',
                jsonb_build_object('origen', 'abono-por-reponer', 'por_reponer_id', r.id,
                                   'credito', r.credito_erp, 'monto', r.monto),
                true, r.branch_id);
            -- Se marca sólo si se mandó: sin nadie a quien avisar, se vuelve a
            -- intentar en la próxima vuelta en vez de quedar «avisado» en falso.
            UPDATE public.creditos_abonos_por_reponer SET avisado_at = now() WHERE id = r.id;
            v_n := v_n + 1;
        END IF;
    END LOOP;
    RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.avisar_abonos_por_reponer() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.avisar_abonos_por_reponer() TO service_role;
