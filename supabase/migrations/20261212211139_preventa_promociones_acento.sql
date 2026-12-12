SET lock_timeout = '5s';
-- Ola de la venta (11), pedido de Diseño (2026-12-12): el banner de la venta se
-- pinta con el `acento` de la oferta publicada ('rojo', 'magenta'…), como en la
-- app. Campo nuevo en preventa_promociones; null sin oferta publicada.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_promociones(bigint,integer[])'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$           coalesce(ofe.titulo, e.texto_corto) AS titulo, ofe.imagen_path
$q$,
     $q$           coalesce(ofe.titulo, e.texto_corto) AS titulo, ofe.imagen_path, ofe.acento
$q$),
    ($q$        SELECT o.titulo,
$q$,
     $q$        SELECT o.titulo, o.acento,
$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'preventa_promociones no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
