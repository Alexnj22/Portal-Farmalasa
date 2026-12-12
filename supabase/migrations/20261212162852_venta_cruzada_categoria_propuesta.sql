SET lock_timeout = '5s';
-- Ola de la venta (11), decisión del usuario vía Integración (2026-12-12): la
-- lista «categoria» de la venta cruzada sugiere ya con lo que propuso la IA.
-- Categoría para SUGERIR = la del producto (`tipo_medicamento`, la aprobada)
-- y, si no tiene, su propuesta pendiente. Sólo para sugerir: el canje de puntos
-- sigue mirando únicamente `products.tipo_medicamento`.
-- Se parte de la definición viva y se reemplazan tres trozos; si alguno no está
-- exactamente una vez, no se toca nada.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_venta_cruzada(bigint,integer[])'::regprocedure);
  v_pend text := $q$(SELECT c.nombre FROM public.producto_categoria_propuestas r
                       JOIN public.product_categories c ON c.id = r.categoria_id
                      WHERE r.product_id = p.id AND r.estado = 'pendiente')$q$;
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$    SELECT DISTINCT p.tipo_medicamento AS cat FROM public.products p
     WHERE p.id = ANY (v_ids) AND nullif(btrim(p.tipo_medicamento), '') IS NOT NULL
  ),$q$,
     $q$    SELECT DISTINCT x.cat FROM (
      SELECT coalesce(nullif(btrim(p.tipo_medicamento), ''), $q$ || v_pend || $q$) AS cat
        FROM public.products p WHERE p.id = ANY (v_ids)) x
     WHERE x.cat IS NOT NULL
  ),
  catprod AS MATERIALIZED (
    SELECT p.id FROM public.products p
     WHERE coalesce(nullif(btrim(p.tipo_medicamento), ''), $q$ || v_pend || $q$) IN (SELECT cat FROM cats)
  ),$q$),
    ($q$       AND p.tipo_medicamento IN (SELECT cat FROM cats)$q$,
     $q$       AND p.id IN (SELECT id FROM catprod)$q$),
    ($q$    SELECT p.id, p.nombre, p.foto_url AS foto, p.tipo_medicamento AS categoria,$q$,
     $q$    SELECT p.id, p.nombre, p.foto_url AS foto,
           coalesce(nullif(btrim(p.tipo_medicamento), ''), $q$ || v_pend || $q$) AS categoria,$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'preventa_venta_cruzada no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
