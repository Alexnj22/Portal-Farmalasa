-- Aprobar frena si queda un lote agregado a mano que entró al sistema después
-- del conteo y no se recontó (aviso LOTE_ENTRO_DESPUES, 2026-11-28): el ajuste
-- mueve la diferencia contra el sistema del conteo (0) y lo sumaría dos veces.
-- Vale para el portal y la app, porque el freno está en la base.

SET lock_timeout = '5s';

DO $mig$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.aprobar_conteo_inventario(uuid,text)'::regprocedure);
  v_new := replace(v_def,
    E'  -- Un producto recontado a medias se cierra (vacío = 0) antes de aprobar\n',
    E'  -- Un lote que entró al sistema después del conteo se recuenta antes (2026-11-28).\n'
    || E'  IF v_conteo.aplica_en_caja AND EXISTS (\n'
    || E'       SELECT 1 FROM public.conteo_caja_problemas_de(p_conteo_id) q\n'
    || E'       WHERE q.tipo = ''LOTE_ENTRO_DESPUES'') THEN\n'
    || E'    RAISE EXCEPTION ''LOTE_ENTRO_DESPUES_SIN_RECONTAR'';\n'
    || E'  END IF;\n\n'
    || E'  -- Un producto recontado a medias se cierra (vacío = 0) antes de aprobar\n');
  IF v_new = v_def THEN RAISE EXCEPTION 'aprobar_conteo_inventario: no se encontró el punto de entrada'; END IF;
  EXECUTE v_new;
END
$mig$;
