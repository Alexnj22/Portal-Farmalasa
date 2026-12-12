SET lock_timeout = '5s';
-- Ola de la venta (11), pedido del usuario (2026-12-12): «¿por qué no veo las
-- IREN? Que la muestre si tengo inventario, y si no, con otro color para
-- pedir. Que avise si es nueva, si ya va a terminar o si no he vendido nada».
-- La tira (sin ids) ya no excluye lo que no hay en la sucursal: trae
-- existencia = 0, y ordena primero lo que hay (por lo vendido) y después lo
-- que no. Campo nuevo `inicio` (de la regla o del renglón) para «nueva».
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_promociones(bigint,integer[])'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$           r.requiere_product_id AS otro_id, coalesce(r.requiere_texto, rq.nombre) AS otro
$q$,
     $q$           r.requiere_product_id AS otro_id, coalesce(r.requiere_texto, rq.nombre) AS otro, r.inicio
$q$),
    ($q$           r.product_id, coalesce(r.producto_texto, pp.nombre)
$q$,
     $q$           r.product_id, coalesce(r.producto_texto, pp.nombre), r.inicio
$q$),
    ($q$public.promocion_texto_corto('promocion', NULL, NULL, NULL, pr.nombre), NULL, NULL
$q$,
     $q$public.promocion_texto_corto('promocion', NULL, NULL, NULL, pr.nombre), NULL, NULL, g.inicio
$q$),
    ($q$           e.fin, coalesce(x.existencia, 0) AS existencia$q$,
     $q$           e.inicio, e.fin, coalesce(x.existencia, 0) AS existencia$q$),
    ($q$     WHERE v_ids IS NOT NULL OR x.existencia > 0
$q$, ''),
    ($q$json_agg(t ORDER BY t.vendido DESC, t.nombre, t.promocion)$q$,
     $q$json_agg(t ORDER BY (t.existencia > 0) DESC, t.vendido DESC, t.nombre, t.promocion)$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'preventa_promociones no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
