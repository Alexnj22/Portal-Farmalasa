SET lock_timeout = '5s';
-- Ola de la venta (9, usuario 2026-12-11): antibiótico con médico obligatorio
-- y «Solicitar receta».
--  · La venta guarda el médico (`preventas.medico_id`), elegido del registro
--    con `buscar_o_crear_medico`. `preventa_directa_preparar` recibe
--    `p_medico` y lo exige para lo que va al libro cuando la fila
--    `preventa_medico_libro` está en 'exigir' (con la pantalla de la 3.0).
--  · La bitácora lo recibe: `bitacora_dispensaciones.medico_venta_id`, puesto
--    por `sincronizar_bitacora_dispensaciones` desde la preventa de la factura,
--    y `get_bitacora_dispensaciones` lo devuelve como `medico_venta` para
--    completar el renglón. El médico del libro sigue siendo el de la receta.
--  · `solicitudes_receta`: quien vende pide una receta; le llega al cargo
--    Medico Consultante (por cargo, nunca por nombre), que la atiende o la
--    rechaza, y quien la pidió recibe la respuesta.
-- Las funciones parten de su definición VIVA.
-- jsonb-agg: solicitar_receta agrega a lo sumo 30 productos para guardarlos en la columna jsonb `productos`.

ALTER TABLE public.preventas ADD COLUMN IF NOT EXISTS medico_id bigint REFERENCES public.medicos(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS preventas_medico_idx ON public.preventas (medico_id) WHERE medico_id IS NOT NULL;
ALTER TABLE public.bitacora_dispensaciones ADD COLUMN IF NOT EXISTS medico_venta_id bigint REFERENCES public.medicos(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS bitacora_dispensaciones_medico_venta_idx ON public.bitacora_dispensaciones (medico_venta_id) WHERE medico_venta_id IS NOT NULL;
COMMENT ON COLUMN public.bitacora_dispensaciones.medico_venta_id IS
  'El médico que se anotó en la venta (preventa). Sirve para completar el renglón; el del libro es el de la receta.';

INSERT INTO public.security_config (key, estado, nota)
VALUES ('preventa_medico_libro', 'observar',
        'Ola de la venta (9): lo que va al libro bajo receta lleva el médico que recetó. observar = la venta sale sin médico, como antes; exigir = preventa_directa_preparar no envía sin médico. Pasar a exigir con la pantalla de la 3.0.')
ON CONFLICT (key) DO NOTHING;

DROP FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint, numeric);
CREATE FUNCTION public.preventa_directa_preparar(p_employee uuid, p_branch bigint, p_customer bigint, p_documento text, p_nota text, p_lineas jsonb, p_preventa bigint DEFAULT NULL::bigint, p_motivo_precio text DEFAULT NULL::text, p_pago text DEFAULT 'contado'::text, p_puntos integer DEFAULT 0, p_total_esperado numeric DEFAULT NULL::numeric, p_asegurado bigint DEFAULT NULL::bigint, p_copago_pct numeric DEFAULT NULL::numeric, p_medico bigint DEFAULT NULL::bigint)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  e public.employees; pv public.preventas; v_c json; v_erp int; v_id bigint; l json; v_err text;
  v_otro boolean; v_cli public.customers; v_total numeric; v_desc numeric := 0; v_pc json; v_canjeable numeric; v_copago numeric; v_aseg public.customers; v_cubre_tope numeric; v_cubre numeric;
  v_conv public.clientes_convenio; v_sin_copago boolean := false; v_leyenda text; v_precio_de bigint; v_med public.medicos;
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
       WHERE public.va_al_libro(dc.clase, p.es_antibiotico)) THEN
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
    UPDATE public.preventas SET estado = 'enviando', customer_id = p_customer, enviada_por = p_employee, medico_id = p_medico,
           correccion_previa = jsonb_build_object('customer_id', pv.customer_id, 'enviada_por', pv.enviada_por),
           corregida_veces = corregida_veces + 1, error = NULL, updated_at = now()
     WHERE id = pv.id;
    v_id := pv.id;
  ELSE
    INSERT INTO public.preventas (branch_id, customer_id, reservas_ids, enviada_por, origen, medico_id)
    VALUES (p_branch, p_customer, '{}', p_employee, 'directa', p_medico) RETURNING id INTO v_id;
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
REVOKE EXECUTE ON FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint, numeric, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preventa_directa_preparar(uuid, bigint, bigint, text, text, jsonb, bigint, text, text, integer, numeric, bigint, numeric, bigint) TO service_role;

DO $do$
DECLARE v_def text;
BEGIN
  v_def := pg_get_functiondef('public.sincronizar_bitacora_dispensaciones(date,date,bigint)'::regprocedure);
  IF position('coalesce(dc.clase, CASE WHEN p.es_antibiotico THEN ''antibiotico'' END) AS clase' in v_def) = 0
     OR position('            estado, motivo_anulacion, anulada_at
        ) VALUES (' in v_def) = 0
     OR position('            CASE WHEN v_anulada THEN now() ELSE NULL END
        );' in v_def) = 0
     OR position('          LEFT JOIN public.employees e ON e.code = s.cod_vendedor' in v_def) = 0 THEN
    RAISE EXCEPTION 'sincronizar_bitacora_dispensaciones no es la esperada: no se toca';
  END IF;
  v_def := replace(v_def, 'coalesce(dc.clase, CASE WHEN p.es_antibiotico THEN ''antibiotico'' END) AS clase',
                          'coalesce(dc.clase, CASE WHEN p.es_antibiotico THEN ''antibiotico'' END) AS clase, pvm.medico_id');
  v_def := replace(v_def, '          LEFT JOIN public.employees e ON e.code = s.cod_vendedor',
                          '          LEFT JOIN public.employees e ON e.code = s.cod_vendedor
          -- El médico que se anotó en la venta (ola de la venta, 9).
          LEFT JOIN LATERAL (SELECT pv.medico_id FROM public.preventas pv
                              WHERE pv.sales_invoice_id = s.id AND pv.medico_id IS NOT NULL
                              ORDER BY pv.id DESC LIMIT 1) pvm ON true');
  v_def := replace(v_def, '            estado, motivo_anulacion, anulada_at
        ) VALUES (', '            estado, motivo_anulacion, anulada_at, medico_venta_id
        ) VALUES (');
  v_def := replace(v_def, '            CASE WHEN v_anulada THEN now() ELSE NULL END
        );', '            CASE WHEN v_anulada THEN now() ELSE NULL END,
            v_r.medico_id
        );');
  EXECUTE v_def;

  v_def := pg_get_functiondef('public.get_bitacora_dispensaciones(bigint,date,date,text,text)'::regprocedure);
  IF position('''medico'', m.nombre, ''numero_junta'', m.numero_junta,' in v_def) = 0
     OR position('        LEFT JOIN public.medicos m ON m.id = r.medico_id' in v_def) = 0 THEN
    RAISE EXCEPTION 'get_bitacora_dispensaciones no es la esperada: no se toca';
  END IF;
  v_def := replace(v_def, '''medico'', m.nombre, ''numero_junta'', m.numero_junta,',
    '''medico'', m.nombre, ''numero_junta'', m.numero_junta,
            ''medico_venta'', CASE WHEN mv.id IS NULL THEN NULL ELSE json_build_object(
                ''id'', mv.id, ''nombre'', mv.nombre, ''junta'', mv.junta, ''numero_junta'', mv.numero_junta) END,');
  v_def := replace(v_def, '        LEFT JOIN public.medicos m ON m.id = r.medico_id',
    '        LEFT JOIN public.medicos m ON m.id = r.medico_id
        LEFT JOIN public.medicos mv ON mv.id = d.medico_venta_id');
  EXECUTE v_def;
END $do$;

-- ── Solicitar receta ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.solicitudes_receta (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id     bigint NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  customer_id   bigint REFERENCES public.customers(id) ON DELETE SET NULL,
  cliente_nombre text,
  pedida_por    uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  productos     jsonb NOT NULL CHECK (jsonb_typeof(productos) = 'array' AND jsonb_array_length(productos) BETWEEN 1 AND 30),
  nota          text CHECK (nota IS NULL OR length(nota) <= 500),
  estado        text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'atendida', 'rechazada', 'cancelada')),
  respuesta     text CHECK (respuesta IS NULL OR length(respuesta) <= 500),
  atendida_por  uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  atendida_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS solicitudes_receta_branch_idx ON public.solicitudes_receta (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS solicitudes_receta_customer_idx ON public.solicitudes_receta (customer_id);
CREATE INDEX IF NOT EXISTS solicitudes_receta_pedida_por_idx ON public.solicitudes_receta (pedida_por);
CREATE INDEX IF NOT EXISTS solicitudes_receta_atendida_por_idx ON public.solicitudes_receta (atendida_por);
CREATE INDEX IF NOT EXISTS solicitudes_receta_pendientes_idx ON public.solicitudes_receta (created_at) WHERE estado = 'pendiente';
DROP TRIGGER IF EXISTS solicitudes_receta_updated_at ON public.solicitudes_receta;
CREATE TRIGGER solicitudes_receta_updated_at BEFORE UPDATE ON public.solicitudes_receta
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
COMMENT ON TABLE public.solicitudes_receta IS
  'Ola de la venta (9): quien vende pide una receta a la médico consultante (cargo 24, Medico Consultante). Se escribe sólo por funciones.';

-- Quién atiende: el cargo Medico Consultante (24), su supervisor (22) y los 4 de administración.
CREATE OR REPLACE FUNCTION public.receta_atiende(p_employee uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  SELECT EXISTS (SELECT 1 FROM public.employees e
                  WHERE e.id = p_employee AND e.status = 'ACTIVO'
                    AND (e.role_id IN (24, 22, 2, 3, 11, 13) OR e.secondary_role_id IN (24, 22)));
$f$;

ALTER TABLE public.solicitudes_receta ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS solicitudes_receta_select ON public.solicitudes_receta;
CREATE POLICY solicitudes_receta_select ON public.solicitudes_receta FOR SELECT TO authenticated
  USING (pedida_por = (SELECT public.auth_employee_id()) OR (SELECT public.receta_atiende(public.auth_employee_id())));

CREATE OR REPLACE FUNCTION public.solicitar_receta(p_branch bigint, p_customer bigint, p_productos jsonb, p_nota text DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE
  v_emp uuid := public.auth_employee_id();
  e public.employees; v_cli public.customers; v_prod jsonb; v_id bigint; v_gente uuid[]; v_suc text; v_quien text; v_n int;
BEGIN
  IF v_emp IS NULL OR NOT public.preventa_puede(v_emp, p_branch) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_productos) IS DISTINCT FROM 'array' OR jsonb_array_length(p_productos) NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'Elige de 1 a 30 productos.';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('producto_id', p.id, 'nombre', p.nombre,
                     'cantidad', greatest(coalesce((x->>'cantidad')::int, 1), 1)) ORDER BY o), '[]')
    INTO v_prod
    FROM jsonb_array_elements(p_productos) WITH ORDINALITY t(x, o)
    JOIN public.products p ON p.id = (x->>'producto_id')::int;
  IF jsonb_array_length(v_prod) <> jsonb_array_length(p_productos) THEN RAISE EXCEPTION 'Uno de los productos no existe.'; END IF;
  IF p_customer IS NOT NULL THEN
    SELECT * INTO v_cli FROM public.customers WHERE id = p_customer;
    IF v_cli.id IS NULL THEN RAISE EXCEPTION 'Ese cliente no existe.'; END IF;
  END IF;

  INSERT INTO public.solicitudes_receta (branch_id, customer_id, cliente_nombre, pedida_por, productos, nota)
  VALUES (p_branch, v_cli.id, v_cli.name, v_emp, v_prod, nullif(left(btrim(coalesce(p_nota, '')), 500), ''))
  RETURNING id INTO v_id;

  SELECT * INTO e FROM public.employees WHERE id = v_emp;
  v_quien := coalesce(e.nombre_corto, e.name);
  SELECT name INTO v_suc FROM public.branches WHERE id = p_branch;
  v_n := jsonb_array_length(v_prod);
  SELECT array_agg(x.id) INTO v_gente FROM public.employees x
   WHERE x.status = 'ACTIVO' AND (x.tipo_ficha IS NULL OR x.tipo_ficha = 'empleado')
     AND (x.role_id = 24 OR x.secondary_role_id = 24);  -- Medico Consultante: decide el cargo
  IF v_gente IS NOT NULL THEN
    PERFORM public.notify_employees(v_gente, 'RECETA_SOLICITADA', 'Solicitud de receta',
      coalesce(v_suc, 'Sucursal') || ': ' || coalesce(v_cli.name, 'cliente sin datos') || ', '
        || CASE WHEN v_n = 1 THEN (v_prod->0->>'nombre') ELSE v_n || ' productos' END
        || '. La pide ' || coalesce(v_quien, 'quien vende') || '.',
      NULL, jsonb_build_object('solicitud_id', v_id, 'branch_id', p_branch), true, p_branch::int);
  END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'RECETA_SOLICITADA', v_id::text,
          jsonb_build_object('branch_id', p_branch, 'customer_id', v_cli.id, 'productos', v_prod), 'ADMIN_PANEL');
  RETURN json_build_object('id', v_id, 'avisados', coalesce(cardinality(v_gente), 0));
END $f$;

CREATE OR REPLACE FUNCTION public.responder_solicitud_receta(p_id bigint, p_estado text, p_respuesta text DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE
  v_emp uuid := public.auth_employee_id(); s public.solicitudes_receta; v_texto text;
BEGIN
  IF v_emp IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO s FROM public.solicitudes_receta WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa solicitud no existe.'; END IF;
  IF s.estado <> 'pendiente' THEN RAISE EXCEPTION 'Esa solicitud ya está %.', s.estado; END IF;
  IF p_estado = 'cancelada' THEN
    IF s.pedida_por <> v_emp THEN RAISE EXCEPTION 'Sólo la cancela quien la pidió.'; END IF;
  ELSIF p_estado IN ('atendida', 'rechazada') THEN
    IF NOT public.receta_atiende(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
    IF p_estado = 'rechazada' AND nullif(btrim(coalesce(p_respuesta, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Escribe por qué no se da la receta.';
    END IF;
  ELSE
    RAISE EXCEPTION 'La solicitud se atiende, se rechaza o se cancela.';
  END IF;
  UPDATE public.solicitudes_receta
     SET estado = p_estado, respuesta = nullif(left(btrim(coalesce(p_respuesta, '')), 500), ''),
         atendida_por = v_emp, atendida_at = now()
   WHERE id = p_id;
  IF p_estado <> 'cancelada' THEN
    v_texto := CASE p_estado WHEN 'atendida' THEN 'La receta está lista' ELSE 'La receta no se dio' END
               || ' para ' || coalesce(rtrim(s.cliente_nombre, '. '), 'el cliente') || '.'
               || coalesce(' ' || nullif(btrim(coalesce(p_respuesta, '')), ''), '');
    PERFORM public.notify_employees(ARRAY[s.pedida_por], 'RECETA_SOLICITADA_RESPUESTA', 'Solicitud de receta', v_texto,
      NULL, jsonb_build_object('solicitud_id', p_id, 'estado', p_estado), true, s.branch_id::int);
  END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'RECETA_SOLICITADA_' || upper(p_estado), p_id::text, jsonb_build_object('respuesta', p_respuesta), 'ADMIN_PANEL');
  RETURN json_build_object('id', p_id, 'estado', p_estado);
END $f$;

-- Lo que ve cada quien: quien atiende, todas (o las de una sucursal); los
-- demás, las de las sucursales donde vende.
CREATE OR REPLACE FUNCTION public.solicitudes_receta_lista(p_estado text DEFAULT 'pendiente', p_branch bigint DEFAULT NULL, p_dias integer DEFAULT 30)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id(); v_atiende boolean;
BEGIN
  IF v_emp IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  v_atiende := public.receta_atiende(v_emp);
  IF NOT v_atiende AND (p_branch IS NULL OR NOT public.preventa_puede(v_emp, p_branch, 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object(
            'id', s.id, 'branch_id', s.branch_id, 'sucursal', b.name, 'customer_id', s.customer_id,
            'cliente', s.cliente_nombre, 'productos', s.productos, 'nota', s.nota, 'estado', s.estado,
            'respuesta', s.respuesta, 'created_at', s.created_at, 'atendida_at', s.atendida_at,
            'pedida_por', json_build_object('id', ep.id, 'nombre', coalesce(ep.nombre_corto, ep.name)),
            'atendida_por', CASE WHEN ea.id IS NOT NULL THEN json_build_object('id', ea.id,
                              'nombre', coalesce(ea.nombre_corto, ea.name)) END)
            ORDER BY s.created_at DESC), '[]'::json)
            FROM public.solicitudes_receta s
            JOIN public.branches b ON b.id = s.branch_id
            JOIN public.employees ep ON ep.id = s.pedida_por
            LEFT JOIN public.employees ea ON ea.id = s.atendida_por
           WHERE (p_estado IS NULL OR s.estado = p_estado)
             AND (p_branch IS NULL OR s.branch_id = p_branch)
             AND s.created_at >= now() - make_interval(days => greatest(coalesce(p_dias, 30), 1)));
END $f$;

REVOKE EXECUTE ON FUNCTION public.receta_atiende(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.solicitar_receta(bigint, bigint, jsonb, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.responder_solicitud_receta(bigint, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.solicitudes_receta_lista(text, bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receta_atiende(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.solicitar_receta(bigint, bigint, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.responder_solicitud_receta(bigint, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.solicitudes_receta_lista(text, bigint, integer) TO authenticated, service_role;
REVOKE ALL ON public.solicitudes_receta FROM anon;
