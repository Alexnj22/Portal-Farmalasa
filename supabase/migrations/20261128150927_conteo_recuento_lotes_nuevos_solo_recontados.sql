-- Los lotes nuevos entran sólo a productos RECONTADOS (2026-11-28).
-- Un producto que no se recontó vale a la hora de su conteo: lo que entró
-- después es un movimiento posterior y el ajuste lo respeta (no se netea).
-- Al recontar, `recontar_conteo_item` marca el renglón antes de llamar, así
-- que el producto que se está recontando ya cuenta como recontado.
SET lock_timeout = '5s';

DO $mig$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.conteo_recuento_lotes_nuevos(uuid,integer)'::regprocedure);
  v_new := replace(v_def,
    E'    GROUP BY 1, 2\n  ), existentes',
    E'    GROUP BY 1, 2\n    HAVING bool_or(recontado_at IS NOT NULL)\n  ), existentes');
  IF v_new = v_def THEN RAISE EXCEPTION 'conteo_recuento_lotes_nuevos: no se encontró el GROUP BY'; END IF;
  EXECUTE v_new;
END
$mig$;
