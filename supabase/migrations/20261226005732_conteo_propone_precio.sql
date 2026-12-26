-- Al contar aparece el precio impreso que el lote ya tiene confirmado, aquí o
-- en otra sucursal (usuario, 2026-12-22). Va dentro de lo que se baja para
-- contar: también sirve sin internet. Sólo lee; no cambia lo que se guarda.
-- Necesita mig_precio_por_lote.sql y el SQL 2 del conteo.
SET lock_timeout = '5s';
DO $m$
DECLARE
  v text := pg_get_functiondef('public.conteo_descarga(uuid)'::regprocedure); c record;
BEGIN
  IF to_regclass('public.lote_precios') IS NULL THEN RAISE EXCEPTION 'Falta mig_precio_por_lote.sql'; END IF;
  FOR c IN SELECT * FROM (VALUES
    ($a$ x GROUP BY 1)
      SELECT coalesce(json_agg(json_build_object('id', p.id,$a$,
     $n$ x GROUP BY 1
      ), precios AS MATERIALIZED (
        SELECT x.pid, json_agg(json_build_object('lote', x.lote, 'precio', x.vineta, 'unidades', x.vineta_unidades) ORDER BY x.lote, x.vineta) lista
          FROM (SELECT DISTINCT l.product_id pid, l.lote, lp.vineta, lp.vineta_unidades FROM lote_precios lp JOIN lotes l ON l.id = lp.lote_id
                 WHERE lp.confirmado AND (v_c.scope_type = 'TOTAL' OR l.product_id IN (SELECT it.pid FROM it))) x GROUP BY 1)
      SELECT coalesce(json_agg(json_build_object('id', p.id,$n$),
    ($a$'lotes', coalesce(it.lotes, '[]'::json)) ORDER BY p.nombre)$a$, $n$'lotes', coalesce(it.lotes, '[]'::json), 'precios', precios.lista) ORDER BY p.nombre)$n$),
    ($a$LEFT JOIN pres ON pres.pid = p.id$a$, $n$LEFT JOIN pres ON pres.pid = p.id LEFT JOIN precios ON precios.pid = p.id$n$)
  ) t(a, n) LOOP
    IF (length(v) - length(replace(v, c.a, ''))) / length(c.a) <> 1 THEN RAISE EXCEPTION 'conteo_descarga cambió'; END IF;
    v := replace(v, c.a, c.n);
  END LOOP;
  EXECUTE v;
END $m$;
