SET lock_timeout = '5s';

-- El 2x1 de la regla se COBRA en la preventa (decisión del usuario, 2026-12-14).
-- La línea es lo que el cliente se lleva (2) y paga (1): su precio y su
-- subtotal son el de la regla, aunque el precio de su lista sea más bajo
-- (Tramafen: $5.75, no $4.90). El usuario acepta el descuadre de existencia:
-- la factura dice 1 y del estante salen 2.
--
-- Dos cuidados:
--  · la caja sólo cobra precios que existen en la ficha, así que se cobra con
--    la lista cuyo precio ES el de la regla (Tramafen y Dolaco: la viñeta). Si
--    ninguna coincide, la línea sólo se marca, como antes;
--  · una promoción con descuento de caja (Iren, Rinokem) no se cobra aquí: el
--    descuento lo aplica la caja y se descontaría dos veces.
-- Un 2x1 armado a mano, sin regla, sigue con su precio de siempre.

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_cotizar(bigint,bigint,jsonb)'::regprocedure);
  v_viejo text;
  i int; j int;
  c_pv constant text := $q$      LEFT JOIN LATERAL (
        SELECT CASE WHEN cm.product_id IS NOT NULL THEN l.monto ELSE pr.precio END AS precio,
               CASE WHEN cm.product_id IS NOT NULL THEN l.monto ELSE pr.vineta END AS regular,
               CASE WHEN cm.product_id IS NOT NULL THEN 'vineta' ELSE pr.lista END AS lista,$q$;
  c_ini constant text := $q$      -- La regla 2x1 vigente que cumple la presentación de la línea (2026-12-14).$q$;
  c_fin constant text := $q$         ORDER BY r.id LIMIT 1) rg ON true
$q$;
BEGIN
  IF v_def LIKE '%lista_cobro%' THEN
    RAISE NOTICE 'preventa_cotizar: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_pv, ''))) / length(c_pv) <> 1
     OR (length(v_def) - length(replace(v_def, c_ini, ''))) / length(c_ini) <> 1
     OR (length(v_def) - length(replace(v_def, c_fin, ''))) / length(c_fin) <> 1 THEN
    RAISE EXCEPTION 'preventa_cotizar: un trozo no aparece exactamente 1 vez';
  END IF;
  -- Se saca la regla de donde estaba (después del precio) …
  i := strpos(v_def, c_ini); j := strpos(v_def, c_fin) + length(c_fin);
  IF j <= i THEN RAISE EXCEPTION 'preventa_cotizar: orden inesperado'; END IF;
  v_viejo := substr(v_def, i, j - i);
  v_def := substr(v_def, 1, i - 1) || substr(v_def, j);
  -- … y va antes, para que el precio la lea.
  v_def := replace(v_def, c_pv, $q$      -- La regla 2x1 vigente que cumple la presentación de la línea (2026-12-14).
      -- Se cobra con la lista cuyo precio es el de la regla (`lista_cobro`); sin
      -- esa lista, o con descuento de caja, sólo se marca.
      LEFT JOIN LATERAL (
        SELECT r.id, round(r.precio, 2) AS precio, coalesce(r.lleva, 2) AS lleva,
               public.promocion_texto_corto(r.tipo, r.precio, r.por_unidad, coalesce(r.requiere_texto, rq.nombre), pm.nombre) AS texto,
               CASE WHEN coalesce(cardinality(pm.descuentos_erp), 0) = 0 THEN
                 CASE round(r.precio, 2)
                   WHEN round(pr.vineta, 2)      THEN 'vineta'
                   WHEN round(pr.descuento_1, 2) THEN 'descuento_1'
                   WHEN round(pr.vip, 2)         THEN 'vip'
                   WHEN round(pr.clinica, 2)     THEN 'clinica'
                   WHEN round(pr.mayoreo, 2)     THEN 'mayoreo' END END AS lista_cobro
          FROM public.promocion_reglas r
          JOIN public.promociones pm ON pm.id = r.promocion_id AND pm.estado = 'activa'
          LEFT JOIN public.products rq ON rq.id = r.requiere_product_id
         WHERE cm.product_id IS NULL AND r.activa AND r.tipo = 'precio_2x1' AND r.product_id = l.producto_id
           AND v_hoy BETWEEN coalesce(r.inicio, v_hoy) AND coalesce(r.fin, v_hoy)
           AND (r.factor IS NULL OR r.factor = l.factor)
           AND (r.id_presentacion IS NULL OR r.id_presentacion = pr.id_presentacion)
         ORDER BY r.id LIMIT 1) rg ON true
      LEFT JOIN LATERAL (
        SELECT CASE WHEN cm.product_id IS NOT NULL THEN l.monto WHEN rg.lista_cobro IS NOT NULL THEN rg.precio ELSE pr.precio END AS precio,
               CASE WHEN cm.product_id IS NOT NULL THEN l.monto ELSE pr.vineta END AS regular,
               CASE WHEN cm.product_id IS NOT NULL THEN 'vineta' WHEN rg.lista_cobro IS NOT NULL THEN rg.lista_cobro ELSE pr.lista END AS lista,$q$);
  IF v_def NOT LIKE '%lista_cobro IS NOT NULL THEN rg.precio%' THEN
    RAISE EXCEPTION 'preventa_cotizar: el reemplazo no entró';
  END IF;
  -- Y la línea dice si se cobró.
  v_def := replace(v_def, $q$        'promocion_lleva', rg.lleva,$q$,
                          $q$        'promocion_lleva', rg.lleva,
        'promocion_cobrada', rg.lista_cobro IS NOT NULL,$q$);
  EXECUTE v_def;
END $$;
