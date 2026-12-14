SET lock_timeout = '5s';

-- Cada regla de promoción con su presentación (decisión del usuario, 2026-12-14).
-- Tramafen 2x1 $5.75 es la caja (factor 10), y la preventa metía 1 unidad suelta.
-- «Debe agregar solo 1 caja. Es 2x1: el cliente se lleva 2 por el precio de 1.»
-- La línea sólo se MARCA: el subtotal no cambia y no hay renglón de regalo
-- (eso espera a que el portal sea la única fuente).
--
-- factor / id_presentacion: la presentación de la regla (null = cualquiera).
-- lleva: cuántas se lleva el cliente (2 en un 2x1); sólo para el rótulo.

ALTER TABLE public.promocion_reglas
  ADD COLUMN IF NOT EXISTS factor int CHECK (factor IS NULL OR factor >= 1),
  ADD COLUMN IF NOT EXISTS id_presentacion int,
  ADD COLUMN IF NOT EXISTS lleva int CHECK (lleva IS NULL OR lleva >= 1);

COMMENT ON COLUMN public.promocion_reglas.factor IS 'Factor de la presentación de la regla (product_precios.factor). Null = cualquiera.';
COMMENT ON COLUMN public.promocion_reglas.id_presentacion IS 'Presentación de la regla (product_precios.id_presentacion), cuando el factor no basta. Null = cualquiera con ese factor.';
COMMENT ON COLUMN public.promocion_reglas.lleva IS 'Cuántas se lleva el cliente (2 en un 2x1). Sólo para el rótulo: la cantidad no se exige.';

-- Siembra de las 4 reglas vigentes de precio_2x1, deducidas de product_precios:
-- Iren (6) y Rinokem (9) tienen una sola presentación; Dolaco (7) tiene dos de
-- factor 1 (por eso sólo el factor); Tramafen (8) es la caja de 10 (viñeta $5.75).
UPDATE public.promocion_reglas SET factor = 1,  lleva = 2 WHERE id IN (6, 7, 9) AND tipo = 'precio_2x1' AND factor IS NULL;
UPDATE public.promocion_reglas SET factor = 10, lleva = 2 WHERE id = 8 AND tipo = 'precio_2x1' AND product_id = 4948 AND factor IS NULL;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_promociones(bigint,integer[])'::regprocedure);
  a text[] := ARRAY[
    $q$           r.requiere_product_id AS otro_id, coalesce(r.requiere_texto, rq.nombre) AS otro, r.inicio$q$,
    $q$           r.product_id, coalesce(r.producto_texto, pp.nombre), r.inicio$q$,
    $q$           public.promocion_texto_corto('promocion', NULL, NULL, NULL, pr.nombre), NULL, NULL, g.inicio$q$,
    $q$             ORDER BY coalesce(pp.factor, 1), pp.vineta DESC LIMIT 1) AS precio,$q$,
    $q$           e.inicio, e.fin, coalesce(x.existencia, 0) AS existencia$q$];
  b text[] := ARRAY[
    $q$           r.requiere_product_id AS otro_id, coalesce(r.requiere_texto, rq.nombre) AS otro, r.inicio,
           r.factor, r.id_presentacion,
           coalesce(r.lleva, CASE WHEN r.tipo = 'precio_2x1' THEN 2 END) AS lleva, round(r.precio, 2) AS precio_promocion$q$,
    $q$           r.product_id, coalesce(r.producto_texto, pp.nombre), r.inicio,
           NULL::int, NULL::int, NULL::int, NULL::numeric$q$,
    $q$           public.promocion_texto_corto('promocion', NULL, NULL, NULL, pr.nombre), NULL, NULL, g.inicio,
           NULL::int, NULL::int, NULL::int, NULL::numeric$q$,
    $q$             -- La viñeta de la presentación de la regla, si la dice.
             ORDER BY (pp.id_presentacion = e.id_presentacion) DESC NULLS LAST,
                      (coalesce(nullif(pp.factor, 0), 1) = e.factor) DESC NULLS LAST,
                      coalesce(pp.factor, 1), pp.vineta DESC LIMIT 1) AS precio,$q$,
    $q$           e.factor, e.id_presentacion, e.lleva, e.precio_promocion,
           e.inicio, e.fin, coalesce(x.existencia, 0) AS existencia$q$];
  i int;
BEGIN
  IF v_def LIKE '%precio_promocion%' THEN
    RAISE NOTICE 'preventa_promociones: ya aplicada'; RETURN;
  END IF;
  FOR i IN 1 .. cardinality(a) LOOP
    IF (length(v_def) - length(replace(v_def, a[i], ''))) / length(a[i]) <> 1 THEN
      RAISE EXCEPTION 'preventa_promociones: el trozo % no aparece exactamente 1 vez', i;
    END IF;
    v_def := replace(v_def, a[i], b[i]);
  END LOOP;
  EXECUTE v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_cotizar(bigint,bigint,jsonb)'::regprocedure);
  a text[] := ARRAY[
    $q$      -- El descuento vigente de la caja para este producto en esta sucursal.$q$,
    $q$        'promocion_aplicada', coalesce(dc.ahorro_u > 0, false),$q$,
    $q$        'precio_con_promocion', CASE WHEN dc.ahorro_u > 0 THEN round(pv.precio - dc.ahorro_u, 2) END,$q$,
    $q$        'promocion_texto', dc.texto,$q$];
  b text[] := ARRAY[
    $q$      -- La regla 2x1 vigente que cumple la presentación de la línea (2026-12-14).
      -- Sólo marca: el subtotal no cambia y la caja la aplica.
      LEFT JOIN LATERAL (
        SELECT r.id, round(r.precio, 2) AS precio, coalesce(r.lleva, 2) AS lleva,
               public.promocion_texto_corto(r.tipo, r.precio, r.por_unidad, coalesce(r.requiere_texto, rq.nombre), pm.nombre) AS texto
          FROM public.promocion_reglas r
          JOIN public.promociones pm ON pm.id = r.promocion_id AND pm.estado = 'activa'
          LEFT JOIN public.products rq ON rq.id = r.requiere_product_id
         WHERE cm.product_id IS NULL AND r.activa AND r.tipo = 'precio_2x1' AND r.product_id = l.producto_id
           AND v_hoy BETWEEN coalesce(r.inicio, v_hoy) AND coalesce(r.fin, v_hoy)
           AND (r.factor IS NULL OR r.factor = l.factor)
           AND (r.id_presentacion IS NULL OR r.id_presentacion = pr.id_presentacion)
         ORDER BY r.id LIMIT 1) rg ON true
      -- El descuento vigente de la caja para este producto en esta sucursal.$q$,
    $q$        'promocion_aplicada', coalesce(dc.ahorro_u > 0, false) OR rg.id IS NOT NULL,
        'promocion_regla_id', rg.id,
        'promocion_lleva', rg.lleva,$q$,
    $q$        'precio_con_promocion', CASE WHEN dc.ahorro_u > 0 THEN round(pv.precio - dc.ahorro_u, 2)
                                     -- Paga una al menor de los dos: el de su lista o el de la regla.
                                     WHEN rg.id IS NOT NULL THEN least(pv.precio, rg.precio) END,$q$,
    $q$        'promocion_texto', coalesce(dc.texto, rg.texto),$q$];
  i int;
BEGIN
  IF v_def LIKE '%promocion_regla_id%' THEN
    RAISE NOTICE 'preventa_cotizar: ya aplicada'; RETURN;
  END IF;
  FOR i IN 1 .. cardinality(a) LOOP
    IF (length(v_def) - length(replace(v_def, a[i], ''))) / length(a[i]) <> 1 THEN
      RAISE EXCEPTION 'preventa_cotizar: el trozo % no aparece exactamente 1 vez', i;
    END IF;
    v_def := replace(v_def, a[i], b[i]);
  END LOOP;
  EXECUTE v_def;
END $$;
