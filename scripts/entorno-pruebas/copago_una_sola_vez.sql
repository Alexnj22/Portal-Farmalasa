-- El copago de Mapfre se anota UNA vez, lo anote quien lo anote (2026-12-24).
--
-- Conviven tres caminos: la pantalla vieja (cobra sin mandar el copago y lo anota
-- ella misma), el servidor (lo que manda la pantalla nueva) y «Pago de Mapfre» a
-- mano. Sólo en el entorno de PRUEBAS, con `execute_sql`. No deja nada: termina
-- siempre en error a propósito. «BIEN» = pasó todo; «FALLA: …» = qué no.
DO $$
DECLARE
  b bigint := (SELECT min(branch_id) FROM employees WHERE status = 'ACTIVO' AND branch_id IS NOT NULL);
  e uuid := (SELECT id FROM employees WHERE status = 'ACTIVO' LIMIT 1);
  hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  mf bigint := mapfre_customer_id(); cli bigint; caso text; pv bigint; inv bigint; r json; n int; q text;
BEGIN
  IF mf IS NULL THEN INSERT INTO customers(erp_id, name) VALUES ('19713', 'MAPFRE PRUEBA') RETURNING id INTO mf; END IF;
  INSERT INTO customers(erp_id, name) VALUES ('QA-ASEG', 'ASEGURADO PRUEBA') RETURNING id INTO cli;

  FOREACH caso IN ARRAY ARRAY['vieja', 'nueva', 'a mano antes', 'a mano en el medio'] LOOP
    INSERT INTO preventas(branch_id, enviada_por, origen, estado, externo_id, total, reservas_ids)
      VALUES (b, e, 'directa', 'viva', 'QA-' || caso, 10, '{}') RETURNING id INTO pv;
    INSERT INTO cobro_kiosco_cobros(preventa_id, branch_id, externo_id, empleado_id, estado, total, efectivo, pago, copago, copago_estado, copago_at)
      VALUES (pv, b, 'QA-' || caso, e, 'finalizada', 10, 10, 'credito',
        jsonb_build_object('asegurado_id', cli, 'monto', 2.5) || CASE WHEN caso = 'vieja' THEN '{}' ELSE '{"forma_pago":"EFECTIVO"}'::jsonb END,
        CASE WHEN caso = 'vieja' THEN 'falta' ELSE 'pendiente' END, now());
    INSERT INTO sales_invoices(erp_invoice_id, branch_id, customer_id, fecha, hora, estado, total, tipo_documento, correlativo)
      VALUES ('QA-' || caso, b, mf, hoy, '10:00', 'FINALIZADA', 10, 'COF', 'QA' || pv) RETURNING id INTO inv;
    INSERT INTO sales_invoice_items(invoice_id, erp_product_id, total_linea, cantidad, descripcion, linea_num)
      VALUES (inv, 0, 2.5, 1, 'DESCUENTO', 1);

    -- Sin anotar, frena el corte.
    SELECT count(*) INTO n FROM json_array_elements(caja_dinero_sin_confirmar(b, NULL, hoy, true)) x
     WHERE x->>'clase' = 'copago_mapfre'
       AND x->>'id' = (SELECT id::text FROM cobro_kiosco_cobros WHERE preventa_id = pv);
    IF n <> 1 THEN RAISE EXCEPTION 'FALLA: % sin anotar no frena el corte', caso; END IF;

    IF caso = 'a mano antes' THEN
      INSERT INTO caja_movimientos_portal(branch_id, tipo, monto, concepto, tipo_codigo, invoice_id, customer_id, fecha, registrado_por, erp_apertura_id)
        VALUES (b, 'ENTRADA', 2.5, 'a mano', 'MAPFRE', inv, cli, hoy, e, 0);
    END IF;

    r := copago_mapfre_tomar(pv);
    IF (r->>'ok')::boolean IS DISTINCT FROM (caso IN ('nueva', 'a mano en el medio')) THEN
      RAISE EXCEPTION 'FALLA: % — el servidor contestó %', caso, r;
    END IF;
    IF (copago_mapfre_tomar(pv)->>'ok')::boolean THEN RAISE EXCEPTION 'FALLA: % se tomó dos veces', caso; END IF;

    IF caso IN ('vieja', 'a mano en el medio') THEN
      INSERT INTO caja_movimientos_portal(branch_id, tipo, monto, concepto, tipo_codigo, invoice_id, customer_id, fecha, registrado_por, erp_apertura_id)
        VALUES (b, 'ENTRADA', 2.5, 'a mano', 'MAPFRE', inv, cli, hoy, e, 0);
    END IF;
    -- El segundo ingreso de la misma factura, sea del servidor o de una persona, no entra.
    BEGIN
      INSERT INTO caja_movimientos_portal(branch_id, tipo, monto, concepto, tipo_codigo, invoice_id, customer_id, fecha, registrado_por, erp_apertura_id, clave_envio)
        VALUES (b, 'ENTRADA', 2.5, 'servidor', 'MAPFRE', inv, cli, hoy, e, 0, 'copago-' || pv);
      IF caso <> 'nueva' THEN RAISE EXCEPTION 'FALLA: % dejó dos ingresos', caso; END IF;
    EXCEPTION WHEN unique_violation THEN
      IF caso = 'nueva' THEN RAISE EXCEPTION 'FALLA: el servidor no pudo anotar el suyo'; END IF;
    END;

    q := copago_mapfre_cerrar(pv);
    IF caso <> 'vieja' AND q IS DISTINCT FROM 'anotado' THEN RAISE EXCEPTION 'FALLA: % quedó en %', caso, q; END IF;
    SELECT count(*) INTO n FROM caja_movimientos_portal WHERE invoice_id = inv AND anulado_at IS NULL;
    IF n <> 1 THEN RAISE EXCEPTION 'FALLA: % dejó % ingresos', caso, n; END IF;
    SELECT count(*) INTO n FROM json_array_elements(caja_dinero_sin_confirmar(b, NULL, hoy, true)) x
     WHERE x->>'clase' = 'copago_mapfre' AND x->>'id' = (SELECT id::text FROM cobro_kiosco_cobros WHERE preventa_id = pv);
    IF n <> 0 THEN RAISE EXCEPTION 'FALLA: % ya anotado sigue frenando', caso; END IF;
    IF copago_mapfre_por_anotar()::text LIKE '%"preventa_id" : ' || pv || ',%' THEN RAISE EXCEPTION 'FALLA: % se volvería a anotar', caso; END IF;
  END LOOP;

  -- La factura llega a medias (sin el renglón del copago): sigue pendiente y se
  -- anota cuando llega completa.
  INSERT INTO preventas(branch_id, enviada_por, origen, estado, externo_id, total, reservas_ids)
    VALUES (b, e, 'directa', 'viva', 'QA-medias', 10, '{}') RETURNING id INTO pv;
  INSERT INTO cobro_kiosco_cobros(preventa_id, branch_id, externo_id, empleado_id, estado, total, efectivo, pago, copago, copago_estado, copago_at)
    VALUES (pv, b, 'QA-medias', e, 'finalizada', 10, 10, 'credito', jsonb_build_object('asegurado_id', cli, 'monto', 3.75, 'forma_pago', 'EFECTIVO'), 'pendiente', now());
  INSERT INTO sales_invoices(erp_invoice_id, branch_id, customer_id, fecha, hora, estado, total, tipo_documento, correlativo)
    VALUES ('QA-medias', b, mf, hoy, '10:00', 'FINALIZADA', 10, 'COF', 'QA' || pv) RETURNING id INTO inv;
  INSERT INTO sales_invoice_items(invoice_id, erp_product_id, total_linea, cantidad, descripcion, linea_num)
    VALUES (inv, (SELECT id FROM products LIMIT 1), 13.75, 1, 'PRODUCTO', 1);
  IF copago_mapfre_por_anotar()::text LIKE '%"preventa_id" : ' || pv || ',%' THEN RAISE EXCEPTION 'FALLA: a medias se intenta anotar'; END IF;
  r := copago_mapfre_tomar(pv);
  SELECT copago_estado INTO q FROM cobro_kiosco_cobros WHERE preventa_id = pv;
  IF (r->>'ok')::boolean OR q <> 'pendiente' THEN RAISE EXCEPTION 'FALLA: la factura a medias dejó el copago en %', q; END IF;
  INSERT INTO sales_invoice_items(invoice_id, erp_product_id, total_linea, cantidad, descripcion, linea_num)
    VALUES (inv, 0, 3.75, 1, 'DESCUENTO', 2);
  IF copago_mapfre_por_anotar()::text NOT LIKE '%"preventa_id" : ' || pv || ',%' THEN RAISE EXCEPTION 'FALLA: completa no se intenta anotar'; END IF;

  -- De un día anterior: ya no promete anotarse solo.
  UPDATE cobro_kiosco_cobros SET created_at = now() - interval '1 day' WHERE preventa_id = pv;
  DELETE FROM cortes_caja WHERE branch_id = b AND tipo = 'Z' AND fecha = hoy - 1;
  SELECT x->>'aviso' INTO q FROM json_array_elements(caja_dinero_sin_confirmar(b, NULL, hoy - 1, true)) x
   WHERE x->>'clase' = 'copago_mapfre' AND x->>'id' = (SELECT id::text FROM cobro_kiosco_cobros WHERE preventa_id = pv);
  IF q IS NULL OR q LIKE '%Se anota solo%' OR q NOT LIKE '%Pago de Mapfre%' THEN RAISE EXCEPTION 'FALLA: el aviso de ayer dice «%»', q; END IF;

  RAISE EXCEPTION 'BIEN: un solo ingreso en los cuatro casos, la factura a medias espera y el de ayer no promete';
END $$;
