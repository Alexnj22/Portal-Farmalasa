SET lock_timeout = '5s';
-- Ola de la venta (5, usuario 2026-12-11): beneficiarios de un convenio
-- (Diócesis): normalmente niños, con el nombre según la receta, ligados a la
-- persona (titular) y al convenio. La próxima vez aparecen para elegirlos, o
-- se agrega otro. La venta guarda el beneficiario (`preventas.beneficiario_id`)
-- y `preventa_directa_preparar` recibe `p_beneficiario` y comprueba que sea de
-- esa persona en ese convenio. Parte de la definición VIVA.

CREATE TABLE IF NOT EXISTS public.convenio_beneficiarios (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  convenio_customer_id bigint NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  titular_customer_id  bigint NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  nombre               text NOT NULL CHECK (btrim(nombre) <> '' AND length(nombre) <= 120),
  fecha_nacimiento     date CHECK (fecha_nacimiento IS NULL OR fecha_nacimiento BETWEEN DATE '1900-01-01' AND DATE '2100-01-01'),
  activo               boolean NOT NULL DEFAULT true,
  creado_por           uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS convenio_beneficiarios_unico
  ON public.convenio_beneficiarios (convenio_customer_id, titular_customer_id, upper(public.f_unaccent(btrim(nombre))));
CREATE INDEX IF NOT EXISTS convenio_beneficiarios_titular_idx ON public.convenio_beneficiarios (titular_customer_id);
CREATE INDEX IF NOT EXISTS convenio_beneficiarios_creado_por_idx ON public.convenio_beneficiarios (creado_por);
DROP TRIGGER IF EXISTS convenio_beneficiarios_updated_at ON public.convenio_beneficiarios;
CREATE TRIGGER convenio_beneficiarios_updated_at BEFORE UPDATE ON public.convenio_beneficiarios
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
COMMENT ON TABLE public.convenio_beneficiarios IS
  'Ola de la venta (5): beneficiarios de un convenio (Diócesis) por persona. Se escribe sólo por funciones.';
ALTER TABLE public.convenio_beneficiarios ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS convenio_beneficiarios_select ON public.convenio_beneficiarios;
CREATE POLICY convenio_beneficiarios_select ON public.convenio_beneficiarios FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('preventa', 'can_view')));
REVOKE ALL ON public.convenio_beneficiarios FROM anon;

ALTER TABLE public.preventas ADD COLUMN IF NOT EXISTS beneficiario_id bigint REFERENCES public.convenio_beneficiarios(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS preventas_beneficiario_idx ON public.preventas (beneficiario_id) WHERE beneficiario_id IS NOT NULL;

INSERT INTO public.security_config (key, estado, nota)
VALUES ('preventa_beneficiario_convenio', 'observar',
        'Ola de la venta (5): la venta a un convenio que cubre un monto (Diócesis) lleva el beneficiario según la receta. observar = sale sin beneficiario, como antes; exigir = preventa_directa_preparar no envía sin él. Pasar a exigir con la pantalla de la 3.0.')
ON CONFLICT (key) DO NOTHING;

DROP FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint, numeric, bigint);
CREATE FUNCTION public.preventa_directa_preparar(p_employee uuid, p_branch bigint, p_customer bigint, p_documento text, p_nota text, p_lineas jsonb, p_preventa bigint DEFAULT NULL::bigint, p_motivo_precio text DEFAULT NULL::text, p_pago text DEFAULT 'contado'::text, p_puntos integer DEFAULT 0, p_total_esperado numeric DEFAULT NULL::numeric, p_asegurado bigint DEFAULT NULL::bigint, p_copago_pct numeric DEFAULT NULL::numeric, p_medico bigint DEFAULT NULL::bigint, p_beneficiario bigint DEFAULT NULL::bigint)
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

  -- Ola de la venta (9, usuario 2026-12-11): lo que va al libro bajo receta
  -- (antibiótico o bajo receta, `va_al_libro`) lleva el médico que recetó. Se
  -- elige del registro (`buscar_o_crear_medico`); se guarda con la venta y la
  -- bitácora lo recibe al completar el renglón. Se exige cuando la fila
  -- `preventa_medico_libro` de security_config está en 'exigir'.
  IF p_medico IS NOT NULL THEN
    SELECT * INTO v_med FROM public.medicos WHERE id = p_medico;
    IF v_med.id IS NULL THEN RAISE EXCEPTION 'Elige al médico del registro.'; END IF;
  ELSIF public.sec_exige('preventa_medico_libro') AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_lineas) x
        JOIN public.products p ON p.id = (x->>'producto_id')::int
        LEFT JOIN public.dispensacion_clases dc ON dc.erp_product_id = p.id
       WHERE coalesce(p.es_antibiotico, false) OR public.va_al_libro(dc.clase, p.es_antibiotico)) THEN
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
REVOKE EXECUTE ON FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint, numeric, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint, numeric, bigint, bigint) TO service_role;

-- Los beneficiarios de una persona en un convenio (los activos primero).
CREATE OR REPLACE FUNCTION public.convenio_beneficiarios_de(p_branch bigint, p_convenio bigint, p_titular bigint)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object('id', b.id, 'nombre', b.nombre, 'fecha_nacimiento', b.fecha_nacimiento,
                                                     'activo', b.activo, 'created_at', b.created_at)
                                   ORDER BY b.activo DESC, b.nombre), '[]'::json)
            FROM public.convenio_beneficiarios b
           WHERE b.convenio_customer_id = p_convenio AND b.titular_customer_id = p_titular);
END $f$;

-- Agregar uno: si ya está (mismo nombre, sin tildes ni mayúsculas), lo devuelve
-- y lo reactiva. Sólo para un convenio que cubre un monto o lleva copago.
CREATE OR REPLACE FUNCTION public.convenio_beneficiario_agregar(p_branch bigint, p_convenio bigint, p_titular bigint,
                                                               p_nombre text, p_fecha_nacimiento date DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id(); v_nombre text := regexp_replace(btrim(coalesce(p_nombre, '')), '\s+', ' ', 'g');
        v_id bigint; v_nuevo boolean := false;
BEGIN
  IF NOT public.preventa_puede(v_emp, p_branch) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clientes_convenio cc WHERE cc.customer_id = p_convenio
                  AND (cc.cubre_monto IS NOT NULL OR cc.copago_pct IS NOT NULL)) THEN
    RAISE EXCEPTION 'Ese cliente no es un convenio con beneficiarios.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = p_titular AND c.fusionada_en_id IS NULL)
     OR public.cliente_es_generico(p_titular) THEN
    RAISE EXCEPTION 'Elige a la persona del listado de clientes.';
  END IF;
  IF v_nombre = '' THEN RAISE EXCEPTION 'Escribe el nombre como viene en la receta.'; END IF;
  IF length(v_nombre) > 120 THEN RAISE EXCEPTION 'El nombre es muy largo.'; END IF;
  SELECT id INTO v_id FROM public.convenio_beneficiarios
   WHERE convenio_customer_id = p_convenio AND titular_customer_id = p_titular
     AND upper(public.f_unaccent(btrim(nombre))) = upper(public.f_unaccent(v_nombre));
  IF v_id IS NOT NULL THEN
    UPDATE public.convenio_beneficiarios SET activo = true,
           fecha_nacimiento = coalesce(p_fecha_nacimiento, fecha_nacimiento)
     WHERE id = v_id AND (NOT activo OR (p_fecha_nacimiento IS NOT NULL AND fecha_nacimiento IS DISTINCT FROM p_fecha_nacimiento));
  ELSE
    INSERT INTO public.convenio_beneficiarios (convenio_customer_id, titular_customer_id, nombre, fecha_nacimiento, creado_por)
    VALUES (p_convenio, p_titular, v_nombre, p_fecha_nacimiento, v_emp) RETURNING id INTO v_id;
    v_nuevo := true;
  END IF;
  RETURN (SELECT json_build_object('id', b.id, 'nombre', b.nombre, 'fecha_nacimiento', b.fecha_nacimiento, 'nuevo', v_nuevo)
            FROM public.convenio_beneficiarios b WHERE b.id = v_id);
END $f$;

REVOKE EXECUTE ON FUNCTION public.convenio_beneficiarios_de(bigint, bigint, bigint) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.convenio_beneficiario_agregar(bigint, bigint, bigint, text, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.convenio_beneficiarios_de(bigint, bigint, bigint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.convenio_beneficiario_agregar(bigint, bigint, bigint, text, date) TO authenticated, service_role;
