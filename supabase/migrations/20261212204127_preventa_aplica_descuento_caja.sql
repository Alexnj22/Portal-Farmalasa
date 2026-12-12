SET lock_timeout = '5s';
-- Ola de la venta (11), pedido del usuario (2026-12-12): «¿por qué no se
-- aplica el precio en promoción?». La caja NO entiende «2x1», «combo» ni
-- «regalo»: aplica al facturar el descuento configurado (descuentos_espejo),
-- POR UNIDAD, sin condición de cantidad ni de otro producto, sobre la lista
-- que ganó (medido en las facturas: IREN FORTE 26.25 → 25.00, 12 de 12;
-- RINOKEM 4.50 → 4.00; el 37 se restó sobre la VIP de $18.40).
--
-- preventa_cotizar calcula ese mismo descuento por línea. Interruptor
-- `preventa_aplica_descuento_caja`:
--   observar → devuelve `promocion_aplicada`, `ahorro_promocion`,
--              `promocion_texto` y `precio_con_promocion`; precio, subtotal y
--              total NO cambian.
--   exigir   → el subtotal ya va con el descuento (y con él el total y el
--              tope del canje). `precio` sigue siendo el de la lista de caja:
--              la factura guarda ese precio_unitario y resta en total_linea,
--              y preventa-caja necesita el precio de lista para elegirlo.
-- Con cobro con monto (Mapfre) no se aplica: el monto ya es el pactado.
-- Si hay más de un descuento vigente, la caja aplica uno sin decir cuál: se
-- toma el más reciente y la línea lo marca (`descuentos_vigentes`).
INSERT INTO public.security_config (key, estado, nota) VALUES (
  'preventa_aplica_descuento_caja', 'observar',
  'Ola de la venta (11): observar = la cotización calcula el descuento de la caja por línea pero el precio y el total no cambian; exigir = el subtotal va con el descuento, como lo cobra la caja. Pasar a exigir cuando una venta real confirme que la caja cobra lo mismo (decide el usuario).')
ON CONFLICT (key) DO NOTHING;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_cotizar(bigint,bigint,jsonb)'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$  v_todas json;
$q$,
     $q$  v_todas json;
  v_aplica_desc boolean := coalesce((SELECT public.sec_exige('preventa_aplica_descuento_caja')), false);
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
$q$),
    ($q$        'subtotal', round(coalesce(pv.precio, 0) * l.cantidad, 2),
$q$,
     $q$        'subtotal', round((coalesce(pv.precio, 0) - CASE WHEN v_aplica_desc THEN coalesce(dc.ahorro_u, 0) ELSE 0 END) * l.cantidad, 2),
        -- Ola de la venta (11): el descuento que aplica la caja al facturar.
        'promocion_aplicada', coalesce(dc.ahorro_u > 0, false),
        'promocion_en_precio', v_aplica_desc AND coalesce(dc.ahorro_u > 0, false),
        'ahorro_promocion', round(coalesce(dc.ahorro_u, 0) * coalesce(l.cantidad, 0), 2),
        'precio_con_promocion', CASE WHEN dc.ahorro_u > 0 THEN round(pv.precio - dc.ahorro_u, 2) END,
        'promocion_texto', dc.texto,
        'descuento_caja_id', dc.id,
        'descuentos_vigentes', coalesce(dc.vigentes, 0),
$q$),
    ($q$               CASE WHEN cm.product_id IS NOT NULL THEN cm.presentacion ELSE pr.tipo END AS tipo) pv ON true
$q$,
     $q$               CASE WHEN cm.product_id IS NOT NULL THEN cm.presentacion ELSE pr.tipo END AS tipo) pv ON true
      -- El descuento vigente de la caja para este producto en esta sucursal.
      LEFT JOIN LATERAL (
        SELECT d.id, count(*) OVER () AS vigentes,
               round(least(pv.precio, CASE d.tipo WHEN '%' THEN pv.precio * d.monto / 100 ELSE d.monto END), 2) AS ahorro_u,
               coalesce(
                 (SELECT public.promocion_texto_corto(r.tipo, r.precio, r.por_unidad, coalesce(r.requiere_texto, rq.nombre), pm.nombre)
                    FROM public.promociones pm
                    JOIN public.promocion_reglas r ON r.promocion_id = pm.id AND r.activa AND r.product_id = l.producto_id
                    LEFT JOIN public.products rq ON rq.id = r.requiere_product_id
                   WHERE d.id = ANY (pm.descuentos_erp) AND pm.estado = 'activa' ORDER BY r.id LIMIT 1),
                 (SELECT public.promocion_texto_corto('promocion', NULL, NULL, NULL, pm.nombre)
                    FROM public.promociones pm WHERE d.id = ANY (pm.descuentos_erp) AND pm.estado = 'activa' ORDER BY pm.id LIMIT 1),
                 d.descripcion) AS texto
          FROM public.descuentos_espejo d
         WHERE cm.product_id IS NULL AND pv.precio IS NOT NULL AND d.borrado_at IS NULL AND d.monto > 0
           AND l.producto_id = ANY (d.productos) AND v_hoy BETWEEN d.inicio AND d.fin
           AND (d.todas_las_salas OR d.branch_id = p_branch)
         ORDER BY d.updated_at DESC, d.id DESC LIMIT 1) dc ON true
$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'preventa_cotizar no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
