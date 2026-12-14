SET lock_timeout = '5s';

-- «Ver alternativas» ordena por rentabilidad y marca «Recomendado» (decisión del
-- usuario, 2026-12-14). El margen sale del costo de la ficha
-- (product_precios.costo) contra la viñeta de la presentación más chica: medido
-- hoy, 1,956 de 1,957 productos con existencia tienen costo. Sin costo, al
-- final y sin marca.
-- «Recomendado» = deja más margen % que el producto original.
-- El costo y el margen NO salen en el JSON: quien vende no los ve.

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_alternativas(bigint,integer)'::regprocedure);
  a text[] := ARRAY[
    $q$DECLARE v_clave text; v_erp int; v_res json; v_dn numeric;$q$,
    $q$  SELECT public.dosis_del_nombre(p.nombre) INTO v_dn FROM public.products p WHERE p.id = p_product;$q$,
    $q$  SELECT json_agg(r ORDER BY r.sugerido DESC, r.precio NULLS LAST, r.id) INTO v_res FROM ($q$,
    $q$           pr.precio, pr.presentacion, pr.factor
      FROM ($q$,
    $q$        SELECT round(pp.vineta, 2) AS precio, pre.tipo AS presentacion, coalesce(pp.factor, 1) AS factor
$q$,
    $q$     LIMIT 40
  ) r;$q$];
  b text[] := ARRAY[
    $q$DECLARE v_clave text; v_erp int; v_res json; v_dn numeric; v_margen numeric;$q$,
    $q$  SELECT public.dosis_del_nombre(p.nombre) INTO v_dn FROM public.products p WHERE p.id = p_product;
  -- El margen del producto que se pidió, con la misma presentación que las alternativas.
  SELECT CASE WHEN pp.costo > 0 THEN (pp.vineta - pp.costo) / pp.vineta END INTO v_margen
    FROM public.product_precios pp
   WHERE pp.product_id = p_product AND pp.activo AND pp.vineta > 0
   ORDER BY coalesce(pp.factor, 1), pp.vineta DESC LIMIT 1;$q$,
    $q$  -- De la más a la menos rentable; el margen no sale.
  SELECT json_agg((to_jsonb(r) - 'margen')::json ORDER BY r.margen DESC NULLS LAST, r.precio NULLS LAST, r.id) INTO v_res FROM ($q$,
    $q$           pr.precio, pr.presentacion, pr.factor,
           CASE WHEN pr.costo > 0 THEN round((pr.precio - pr.costo) / pr.precio, 4) END AS margen,
           coalesce(pr.costo > 0 AND (pr.precio - pr.costo) / pr.precio > v_margen, false) AS recomendado
      FROM ($q$,
    $q$        SELECT round(pp.vineta, 2) AS precio, pre.tipo AS presentacion, coalesce(pp.factor, 1) AS factor, pp.costo
$q$,
    $q$     ORDER BY margen DESC NULLS LAST, c.id
     LIMIT 40
  ) r;$q$];
  i int;
BEGIN
  IF v_def LIKE '%v_margen%' THEN
    RAISE NOTICE 'preventa_alternativas: ya aplicada'; RETURN;
  END IF;
  FOR i IN 1 .. cardinality(a) LOOP
    IF (length(v_def) - length(replace(v_def, a[i], ''))) / length(a[i]) <> 1 THEN
      RAISE EXCEPTION 'preventa_alternativas: el trozo % no aparece exactamente 1 vez', i;
    END IF;
    v_def := replace(v_def, a[i], b[i]);
  END LOOP;
  EXECUTE v_def;
END $$;
