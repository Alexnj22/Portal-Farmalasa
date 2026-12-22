-- La compra sin cuenta, en lo que es DINERO: total con y sin 2x1, misma clave =
-- misma reserva, y pago tardío (2026-12-21). SÓLO en el entorno de pruebas.
-- Todo pasa dentro de un DO que termina en RAISE EXCEPTION: nada queda escrito.
-- El «error» ES el resultado: «RESULTADO OK …» o «RESULTADO MAL …».
--
-- Se corre con `execute_sql` contra el branch (ref en .env.staging). Lo que la
-- app muestra con esas respuestas se prueba en tests/unit/compraSinCuenta.test.js.
DO $prueba$
DECLARE
  v_sala bigint; v_prod int; v_promo int; v_pub numeric; v_p bigint;
  r jsonb; r2 jsonb; v_id bigint; v_pago bigint; v_ident text; v_monto numeric; n int; n2 int;
  k text := 'inv-prueba-'; ok int := 0; mal text := ''; v_apartadas numeric; v_res bigint; v_refs text[];
  base jsonb; c record;
BEGIN
  IF (SELECT count(*) FROM public.employees) > 20 THEN
    RAISE EXCEPTION 'Esto parece producción: la batería de pruebas no se corre acá.';
  END IF;
  UPDATE public.app_ajustes SET invitado_activo = true;

  -- Dos productos de unidad, sin receta, con existencia en la misma sucursal.
  CREATE TEMP TABLE cand ON COMMIT DROP AS
    SELECT x.product_id, (e ->> 'branch_id')::bigint AS branch_id, x.precio_publico
      FROM (SELECT array_agg(DISTINCT product_id) ids FROM (SELECT product_id FROM public.product_precios WHERE activo ORDER BY product_id LIMIT 300) z) l,
           LATERAL json_to_recordset(public.app_precios_invitado(l.ids)) x(product_id int, factor int, precio_publico numeric, lleva int, vendible boolean),
           LATERAL json_array_elements(public.app_existencias_netas(ARRAY[x.product_id])) e
     WHERE x.factor = 1 AND x.vendible AND x.lleva IS NULL AND (e ->> 'disponibles')::numeric >= 8
       AND cardinality(public.app_productos_bajo_receta(ARRAY[x.product_id])) = 0
       AND EXISTS (SELECT 1 FROM public.branches b WHERE b.id = (e ->> 'branch_id')::bigint AND b.type = 'FARMACIA');
  SELECT a.branch_id, a.product_id, b.product_id, a.precio_publico INTO v_sala, v_prod, v_promo, v_pub
    FROM cand a JOIN cand b USING (branch_id) WHERE a.product_id < b.product_id ORDER BY 1, 2, 3 LIMIT 1;
  IF v_sala IS NULL THEN RAISE EXCEPTION 'RESULTADO MAL: no hay productos con existencia para probar'; END IF;

  INSERT INTO public.promociones (nombre, estado, tipo) VALUES ('ZZQA 2x1', 'activa', 'producto') RETURNING id INTO v_p;
  INSERT INTO public.promocion_reglas (producto_texto, promocion_id, tipo, product_id, factor, precio, lleva, inicio, fin, activa)
    VALUES ('ZZQA', v_p, 'precio_2x1', v_promo, 1, 3.00, 2, current_date - 2, current_date + 5, true);
  INSERT INTO public.ofertas_clientes (titulo, inicio, fin, publicada, exclusiva, promocion_id, productos)
    VALUES ('ZZQA 2x1', current_date - 2, current_date + 5, true, false, v_p, '[]');

  -- Un DUI por renglón (el dígito verificador se calcula) para no topar con el
  -- máximo de reservas sin pagar.
  FOR c IN
    SELECT * FROM (VALUES
      (1, 'normal: 3 × Público',            v_prod,  3, round(v_pub * 3, 2),        'creada'),
      (2, 'normal: total de menos',         v_prod,  3, round(v_pub * 3, 2) - 0.01, 'precio'),
      (3, 'normal: total de más',           v_prod,  3, round(v_pub * 3, 2) + 0.01, 'precio'),
      (4, '2x1: 2 promociones = 6.00',      v_promo, 2, 6.00,                       'creada'),
      (5, '2x1: cobrada como 4 unidades',   v_promo, 2, 12.00,                      'precio'),
      (6, '2x1: sin existencia para las dos', v_promo, 999, 2997.00,                'existencia')
    ) t(i, nombre, prod, cant, total, espera)
  LOOP
    base := jsonb_build_object('clave_envio', k || c.i || '-0000000000', 'nombres', 'Zzqa Prueba', 'apellidos', 'Dinero ' || chr(64 + c.i) || ' Total',
      'documento', (SELECT d || ((10 - sum(substr(d, g, 1)::int * (10 - g)) % 10) % 10)::text FROM (SELECT '9540000' || c.i AS d) q, generate_series(1, 8) g GROUP BY d),
      'telefono', '7954000' || c.i, 'branch_id', v_sala, 'items', jsonb_build_array(jsonb_build_object('id', c.prod, 'factor', 1, 'cantidad', c.cant)),
      'total_esperado', c.total, 'acepta_terminos', true, 'terminos_version', 'prueba', 'pago_listo', true);
    r := public.invitado_reserva_crear(base)::jsonb;
    IF coalesce(CASE r ->> 'estado' WHEN 'rechazada' THEN r ->> 'motivo' ELSE r ->> 'estado' END, '') = c.espera
       AND (c.espera <> 'creada' OR (r ->> 'total')::numeric = c.total)
    THEN ok := ok + 1; ELSE mal := mal || format(' · %s → %s', c.nombre, r - 'token'); END IF;

    IF c.i IN (1, 4) THEN
      -- La misma clave, tal cual y con otro DUI y otro total: la MISMA reserva y UN cobro.
      SELECT count(*) INTO n FROM public.app_reservas_pagos;
      r2 := public.invitado_reserva_crear(base)::jsonb;
      IF r2 ->> 'estado' = 'anterior' AND r2 ->> 'token' = r ->> 'token' AND r2 ->> 'pedido' = r ->> 'pedido' THEN ok := ok + 1; ELSE mal := mal || ' · misma clave ' || (r2 - 'token')::text; END IF;
      r2 := public.invitado_reserva_crear(base || jsonb_build_object('documento', '000000000', 'total_esperado', 999))::jsonb;
      SELECT count(*) INTO n2 FROM public.app_reservas_pagos;
      IF r2 ->> 'estado' = 'anterior' AND r2 ->> 'token' = r ->> 'token' AND n2 = n THEN ok := ok + 1; ELSE mal := mal || ' · misma clave, otro DUI ' || (r2 - 'token')::text; END IF;

      -- Pago TARDÍO: se vence sin pagar, y el pago entra después.
      SELECT i.id, g.id, g.identificador, g.monto INTO v_id, v_pago, v_ident, v_monto
        FROM public.app_reservas_invitado i JOIN public.app_reservas_pagos g ON g.id = i.pago_id WHERE i.pedido = r ->> 'pedido';
      IF v_monto = c.total THEN ok := ok + 1; ELSE mal := mal || format(' · el cobro es %s y no %s', v_monto, c.total); END IF;
      UPDATE public.app_reservas_invitado SET created_at = now() - interval '50 minutes', enlace_tomado_at = now() - interval '50 minutes' WHERE id = v_id;
      PERFORM public.invitado_vencer(v_id);
      r2 := public.invitado_reserva_leer(NULL, v_id)::jsonb;
      IF r2 ->> 'estado' = 'vencida' AND r2 ->> 'codigo' IS NULL THEN ok := ok + 1; ELSE mal := mal || ' · no venció: ' || (r2 ->> 'estado'); END IF;
      PERFORM public.app_pedido_de_borrador(v_pago);
      PERFORM public.app_reserva_pago_confirmar(v_ident, 'ZZQA-' || v_ident, v_monto, true, 'QA', 'Tarjeta', '{}'::jsonb);
      -- El aviso repetido no crea otra.
      PERFORM public.app_pedido_de_borrador(v_pago);
      PERFORM public.app_reserva_pago_confirmar(v_ident, 'ZZQA-' || v_ident, v_monto, true, 'QA', 'Tarjeta', '{}'::jsonb);
      r2 := public.invitado_reserva_leer(NULL, v_id)::jsonb;
      SELECT count(*), sum(round(x.precio_unitario * x.cantidad, 2)) INTO n, v_monto FROM public.app_reservas x WHERE x.pedido = r ->> 'pedido' AND x.pago_estado = 'pagado';
      IF r2 ->> 'estado' = 'pagada' AND r2 ->> 'codigo' IS NOT NULL AND n = 1 AND v_monto = c.total THEN ok := ok + 1;
      ELSE mal := mal || format(' · pago tardío %s: %s, %s reservas por %s', c.nombre, r2 ->> 'estado', n, v_monto); END IF;

      -- Lo pagado queda apartado en UNIDADES: el 2x1 separa las dos.
      SELECT coalesce(max((e ->> 'apartadas')::numeric), 0) INTO v_apartadas FROM json_array_elements(public.app_existencias_netas(ARRAY[c.prod])) e WHERE (e ->> 'branch_id')::bigint = v_sala;
      SELECT v_apartadas - coalesce(sum(x.cantidad * x.factor * x.lleva), 0) INTO v_apartadas FROM public.app_reservas x
       WHERE x.producto_id = c.prod AND x.branch_id = v_sala AND x.pedido IS DISTINCT FROM r ->> 'pedido' AND x.estado IN ('en_revision', 'pendiente', 'lista');
      IF v_apartadas = (CASE c.i WHEN 4 THEN 4 ELSE 3 END) THEN ok := ok + 1; ELSE mal := mal || format(' · %s apartó %s', c.nombre, v_apartadas); END IF;

      IF c.i = 4 THEN
        PERFORM set_config('request.jwt.claims', (SELECT json_build_object('sub', u.id, 'role', 'authenticated')::text FROM auth.users u WHERE u.email ILIKE 'pruebas@%' LIMIT 1), true);
        -- Encargado a Bodega: 2 promociones son 4 unidades, y no está lista hasta que llegan las 4.
        SELECT x.id INTO v_res FROM public.app_reservas x WHERE x.pedido = r ->> 'pedido';
        r2 := public.reserva_encargar_a_bodega(v_res)::jsonb;
        IF (r2 ->> 'cantidad')::int = 4 THEN ok := ok + 1; ELSE mal := mal || ' · a Bodega se encargó ' || (r2 ->> 'cantidad'); END IF;
        UPDATE public.app_encargos e SET estado = 'confirmado', precio_unitario = 4.54, fecha_estimada = current_date + 1 WHERE e.reserva_id = v_res;
        IF (SELECT e.estado FROM public.app_encargos e WHERE e.reserva_id = v_res) = 'aceptado' THEN ok := ok + 1; ELSE mal := mal || ' · promoción pagada: Bodega preguntó otro precio'; END IF;
        PERFORM public.reserva_sumar_llegada(v_res, 2, 'prueba');
        IF (SELECT x.estado || x.traslado_nota FROM public.app_reservas x WHERE x.id = v_res) = 'pendienteLlegaron 2 de 4.' THEN ok := ok + 1; ELSE mal := mal || ' · con 2 de 4 unidades: ' || (SELECT x.estado || ' ' || coalesce(x.traslado_nota, '') FROM public.app_reservas x WHERE x.id = v_res); END IF;
        PERFORM public.reserva_sumar_llegada(v_res, 2, 'prueba');
        IF (SELECT x.estado FROM public.app_reservas x WHERE x.id = v_res) = 'lista' THEN ok := ok + 1; ELSE mal := mal || ' · con las 4 no quedó lista'; END IF;
        -- En la pantalla de la sucursal: con 3 unidades alcanza para UNA de las dos promociones.
        UPDATE public.app_reservas x SET estado = 'cancelada' WHERE x.producto_id = v_promo AND x.branch_id = v_sala AND x.pedido IS DISTINCT FROM r ->> 'pedido' AND x.estado = 'lista';
        UPDATE public.app_reservas x SET estado = 'lista', lista_at = now() WHERE x.pedido = r ->> 'pedido';
        DELETE FROM public.inventory i USING public.erp_sucursal_map m WHERE m.erp_sucursal_id = i.erp_sucursal_id AND m.branch_id = v_sala AND i.erp_product_id = v_promo;
        INSERT INTO public.inventory (erp_sucursal_id, erp_product_id, cantidad, presentacion, detalle, lote)
          SELECT m.erp_sucursal_id, v_promo, 3, 'ZZQA', 'x1', 'ZZQA' FROM public.erp_sucursal_map m WHERE m.branch_id = v_sala AND NOT m.es_bodega;
        PERFORM set_config('request.jwt.claims', (SELECT json_build_object('sub', u.id, 'role', 'authenticated')::text FROM auth.users u WHERE u.email ILIKE 'pruebas@%' LIMIT 1), true);
        SELECT e::jsonb INTO r2 FROM json_array_elements(public.reservas_de_sucursal(v_sala)) e WHERE e ->> 'pedido' = r ->> 'pedido';
        PERFORM set_config('request.jwt.claims', '', true);
        IF (r2 ->> 'lleva', r2 ->> 'faltan_en_sala', r2 ->> 'hay_en_sala') = ('2', '1', '1') THEN ok := ok + 1;
        ELSE mal := mal || format(' · pantalla: lleva %s, faltan %s, hay %s', r2 ->> 'lleva', r2 ->> 'faltan_en_sala', r2 ->> 'hay_en_sala'); END IF;

        -- Con UNA unidad libre no se vende un 2x1; con dos, sí.
        UPDATE public.app_reservas x SET estado = 'cancelada' WHERE x.producto_id = v_promo AND x.branch_id = v_sala AND x.estado IN ('en_revision', 'pendiente', 'lista');
        FOR n IN 1..2 LOOP
          UPDATE public.inventory SET cantidad = n WHERE erp_product_id = v_promo AND lote = 'ZZQA';
          r2 := public.invitado_reserva_crear(base || jsonb_build_object('clave_envio', k || 'unidad-0000000' || n, 'documento', '954000996', 'telefono', '79540099',
                  'apellidos', 'Unidad Total', 'items', jsonb_build_array(jsonb_build_object('id', v_promo, 'factor', 1, 'cantidad', 1)), 'total_esperado', 3))::jsonb;
          IF coalesce(r2 ->> 'motivo', r2 ->> 'estado') = (CASE n WHEN 1 THEN 'existencia' ELSE 'creada' END) THEN ok := ok + 1; ELSE mal := mal || format(' · 2x1 con %s unidad(es): %s', n, r2 - 'token'); END IF;
        END LOOP;
      END IF;
    END IF;
  END LOOP;

  -- Datos retirados: el mismo motivo y el mismo texto que el tope de intentos.
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'huella_datos_clientes') THEN PERFORM vault.create_secret('zzqa', 'huella_datos_clientes'); END IF;
  -- La solicitud firmada no hace falta para esto: la llave se quita y vuelve con el RAISE.
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.clientes_anonimizados'::regclass AND contype = 'f' AND confrelid = 'public.solicitudes_datos'::regclass LOOP
    EXECUTE format('ALTER TABLE public.clientes_anonimizados DROP CONSTRAINT %I', c.conname);
  END LOOP;
  SELECT min(id) INTO v_res FROM public.customers;
  INSERT INTO public.clientes_anonimizados (customer_id, fichas, solicitud_id) VALUES (v_res, '{}', gen_random_uuid()) RETURNING id INTO v_id;
  INSERT INTO public.clientes_anonimizados_huellas (tipo, huella, customer_id, anonimizacion_id) VALUES ('documento', public.datos_huella('documento', '954000970'), v_res, v_id);
  base := base || jsonb_build_object('apellidos', 'Retirada Total', 'items', jsonb_build_array(jsonb_build_object('id', v_prod, 'factor', 1, 'cantidad', 1)), 'total_esperado', v_pub);
  r := public.invitado_reserva_crear(base || jsonb_build_object('clave_envio', k || 'retirada-00000001', 'documento', '954000970', 'telefono', '79540077'))::jsonb;
  FOR n IN 1..4 LOOP
    r2 := public.invitado_reserva_crear(base || jsonb_build_object('clave_envio', k || 'tope-0000000000' || n, 'documento', '954000988', 'telefono', '79540088'))::jsonb;
  END LOOP;
  IF r ->> 'estado' = 'rechazada' AND r = r2 THEN ok := ok + 1; ELSE mal := mal || format(' · retirados %s / tope %s', r - 'token', r2 - 'token'); END IF;

  -- Una ficha por confirmar no recibe la compra, aunque el nombre y el teléfono sean los suyos.
  CREATE OR REPLACE FUNCTION public.cliente_por_confirmar(p_customer_id bigint) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'extensions' AS 'SELECT EXISTS (SELECT 1 FROM public.customers WHERE id = p_customer_id AND notes = ''zzqa por confirmar'')';
  FOR n IN 1..2 LOOP
    INSERT INTO public.customers (name, phone, categoria, notes) VALUES ('ZZQA LIGAR ' || chr(64 + n) || ' TOTAL', '7954-006' || n, 'Consumidor', CASE n WHEN 1 THEN 'zzqa por confirmar' ELSE 'zzqa' END) RETURNING id INTO v_id;
    r := public.invitado_reserva_crear(base || jsonb_build_object('clave_envio', k || 'ligar-000000000' || n, 'documento', (ARRAY['954000912', '954000920'])[n], 'telefono', '7954006' || n,
           'nombres', 'Zzqa Ligar', 'apellidos', chr(64 + n) || ' Total'))::jsonb;
    IF r ->> 'estado' = 'aviso' OR r ->> 'motivo' = 'nombre' THEN
      r := public.invitado_reserva_crear(base || jsonb_build_object('clave_envio', k || 'ligar-100000000' || n, 'documento', (ARRAY['954000912', '954000920'])[n], 'telefono', '7954006' || n,
           'nombres', 'Zzqa Ligar', 'apellidos', chr(64 + n) || ' Total'))::jsonb;
    END IF;
    SELECT i.id INTO v_res FROM public.app_reservas_invitado i WHERE i.pedido = r ->> 'pedido';
    IF (public.invitado_ficha(v_res) = v_id) = (n = 2) THEN ok := ok + 1; ELSE mal := mal || format(' · ligar caso %s: %s', n, r - 'token'); END IF;
  END LOOP;

  -- Repetir la revisión en el mismo minuto no vuelve a preguntar.
  SELECT array_agg(g.identificador) INTO v_refs FROM public.app_reservas_pagos g JOIN public.app_reservas_invitado i ON i.pago_id = g.id WHERE i.id = v_res;
  IF json_array_length(public.invitado_preguntar_tomar(v_refs)) = 1 AND json_array_length(public.invitado_preguntar_tomar(v_refs)) = 0 THEN ok := ok + 1; ELSE mal := mal || ' · se preguntó dos veces en el mismo minuto'; END IF;

  -- Entrar a una cuenta en un teléfono compartido: sólo pasa la compra con SU DUI.
  INSERT INTO public.customers (name, dui, categoria, notes) VALUES ('ZZQA OTRA PERSONA DEL TELEFONO', '95400099-6', 'Consumidor', 'zzqa') RETURNING id INTO v_id;
  -- La función y la mirada van en dos sentencias: juntas se vería la fila de antes.
  r2 := to_jsonb(public.invitado_ligar(v_id, ARRAY[r ->> 'token']));
  IF r2 = '[]'
     AND (SELECT i.customer_id IS DISTINCT FROM v_id FROM public.app_reservas_invitado i WHERE i.id = v_res)
  THEN ok := ok + 1; ELSE mal := mal || ' · la compra pasó a la cuenta de otra persona'; END IF;
  INSERT INTO public.customers (name, dui, categoria, notes) VALUES ('ZZQA QUIEN COMPRO EN EL TELEFONO', '95400092-0', 'Consumidor', 'zzqa') RETURNING id INTO v_id;
  FOR n IN 1..2 LOOP -- repetir contesta lo mismo
    r2 := to_jsonb(public.invitado_ligar(v_id, ARRAY[r ->> 'token', repeat('f', 64)]));
    IF r2 = jsonb_build_array(r ->> 'token')
       AND (SELECT i.customer_id = v_id FROM public.app_reservas_invitado i WHERE i.id = v_res)
    THEN ok := ok + 1; ELSE mal := mal || format(' · su compra no pasó a su cuenta (%s)', n); END IF;
  END LOOP;

  RAISE EXCEPTION 'RESULTADO % — % bien de 32%', CASE WHEN mal = '' AND ok = 32 THEN 'OK' ELSE 'MAL' END, ok, mal;
END $prueba$;
