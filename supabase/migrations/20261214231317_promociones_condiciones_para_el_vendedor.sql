SET lock_timeout = '5s';

-- Las condiciones de cada promoción (decisión del usuario, 2026-12-14): hasta
-- agotar existencias, formas de pago (todas, o todas menos crédito) y un texto
-- libre. La vigencia, cómo se entrega y la presentación salen de la regla.
-- El vendedor las ve en el botón «i» de Preventa; la nota queda interna.

ALTER TABLE public.promociones
  ADD COLUMN IF NOT EXISTS hasta_agotar boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sin_credito boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS condiciones_extra text;

COMMENT ON COLUMN public.promociones.hasta_agotar IS 'La promoción vale hasta agotar existencias.';
COMMENT ON COLUMN public.promociones.sin_credito IS 'Se paga de cualquier forma menos crédito.';
COMMENT ON COLUMN public.promociones.condiciones_extra IS 'Condiciones que ve el vendedor y no encajan en los otros campos. La nota es interna.';

-- Las 4 activas, como las dio el usuario.
UPDATE public.promociones SET sin_credito = true WHERE id IN (42, 45, 46, 47) AND NOT sin_credito;
UPDATE public.promociones SET hasta_agotar = true WHERE id = 45 AND NOT hasta_agotar;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_promociones(bigint,integer[])'::regprocedure);
  a text[] := ARRAY[
    $q$coalesce(r.lleva, CASE WHEN r.tipo = 'precio_2x1' THEN 2 END) AS lleva, round(r.precio, 2) AS precio_promocion$q$,
    $q$NULL::int, NULL::int, NULL::int, NULL::numeric$q$,
    $q$           coalesce(ofe.titulo, e.texto_corto) AS titulo, ofe.imagen_path, ofe.acento
      FROM elegidos e
$q$];
  b text[] := ARRAY[
    $q$coalesce(r.lleva, CASE WHEN r.tipo = 'precio_2x1' THEN 2 END) AS lleva, round(r.precio, 2) AS precio_promocion, r.por_unidad$q$,
    $q$NULL::int, NULL::int, NULL::int, NULL::numeric, NULL::numeric$q$,
    $q$           coalesce(ofe.titulo, e.texto_corto) AS titulo, ofe.imagen_path, ofe.acento,
           -- Las condiciones del botón «i» (2026-12-14).
           pz.presentacion, e.por_unidad,
           (e.precio_promocion IS NOT NULL AND coalesce(cardinality(pc.descuentos_erp), 0) = 0) AS se_cobra_en_preventa,
           coalesce(pc.hasta_agotar, false) AS hasta_agotar, coalesce(pc.sin_credito, false) AS sin_credito,
           nullif(btrim(pc.condiciones_extra), '') AS condiciones_extra,
           array_remove(ARRAY[
             CASE WHEN e.tipo = 'precio_2x1' AND e.lleva > 1 THEN
               'Se cobra 1' || coalesce(' a $' || to_char(e.precio_promocion, 'FM999990.00'), '')
               || CASE WHEN e.lleva = 2 THEN ' y se entrega otro gratis'
                       ELSE ' y se entregan ' || (e.lleva - 1) || ' gratis' END END,
             CASE WHEN pz.presentacion IS NOT NULL THEN 'Presentación: ' || pz.presentacion END,
             CASE WHEN e.inicio IS NOT NULL AND e.fin IS NOT NULL
                    THEN 'Del ' || to_char(e.inicio, 'DD/MM/YYYY') || ' al ' || to_char(e.fin, 'DD/MM/YYYY')
                  WHEN e.fin IS NOT NULL THEN 'Hasta el ' || to_char(e.fin, 'DD/MM/YYYY') END,
             CASE WHEN pc.hasta_agotar THEN 'Hasta agotar existencias' END,
             CASE WHEN pc.sin_credito THEN 'Todo tipo de pago, menos crédito' ELSE 'Todo tipo de pago' END,
             nullif(btrim(pc.condiciones_extra), '')
           ], NULL) AS condiciones
      FROM elegidos e
      LEFT JOIN public.promociones pc ON pc.id = e.promocion_id
      -- El nombre de la presentación de la regla: «Caja x10».
      LEFT JOIN LATERAL (
        SELECT replace(initcap(pre.tipo), ' X ', ' x') || CASE WHEN e.factor > 1 AND position('X' IN upper(pre.tipo)) = 0
                                         THEN ' x' || e.factor ELSE '' END AS presentacion
          FROM public.product_precios pp JOIN public.presentaciones pre ON pre.id = pp.id_presentacion
         WHERE e.factor IS NOT NULL AND pp.product_id = e.id AND pp.activo
           AND (pp.id_presentacion = e.id_presentacion
                OR (e.id_presentacion IS NULL AND coalesce(nullif(pp.factor, 0), 1) = e.factor))
         ORDER BY pp.vineta DESC LIMIT 1) pz ON true
$q$];
  n int[] := ARRAY[1, 2, 1];
  i int;
BEGIN
  IF v_def LIKE '%sin_credito%' THEN
    RAISE NOTICE 'preventa_promociones: ya aplicada'; RETURN;
  END IF;
  FOR i IN 1 .. cardinality(a) LOOP
    IF (length(v_def) - length(replace(v_def, a[i], ''))) / length(a[i]) <> n[i] THEN
      RAISE EXCEPTION 'preventa_promociones: el trozo % no aparece % vez/veces', i, n[i];
    END IF;
    v_def := replace(v_def, a[i], b[i]);
  END LOOP;
  EXECUTE v_def;
END $$;
