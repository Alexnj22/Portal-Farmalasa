SET lock_timeout = '5s';
-- Categorías (decisión del usuario, 2026-12-12): desde el 1-ene el canje de
-- puntos usa la categoría aprobada y, si el producto no tiene, la propuesta
-- pendiente. Hoy son 145 productos (138 a Conveniencia, 7 a Recargas de
-- Saldo). Interruptor `canje_usa_categoria_propuesta`: observar = sólo la
-- aprobada, como antes; exigir = también la propuesta. El único sitio que
-- decide «canjea puntos» es preventa_cotizar; preventa_directa_preparar lee
-- el `canjea_puntos` de la línea y la caja no lo recalcula.
INSERT INTO public.security_config (key, estado, nota) VALUES (
  'canje_usa_categoria_propuesta', 'observar',
  'Categorías: observar = el canje de puntos mira sólo la categoría aprobada; exigir = si no hay aprobada, también la propuesta pendiente. Pasar a exigir el 1-ene.')
ON CONFLICT (key) DO NOTHING;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_cotizar(bigint,bigint,jsonb)'::regprocedure);
  v_viejo text := $q$LEFT JOIN public.product_categories pcat ON pcat.nombre = p.tipo_medicamento$q$;
  v_nuevo text := $q$LEFT JOIN public.product_categories pcat ON pcat.nombre = CASE
        WHEN (SELECT public.sec_exige('canje_usa_categoria_propuesta'))
        THEN coalesce(nullif(btrim(p.tipo_medicamento), ''),
                      (SELECT c.nombre FROM public.producto_categoria_propuestas r
                         JOIN public.product_categories c ON c.id = r.categoria_id
                        WHERE r.product_id = p.id AND r.estado = 'pendiente'))
        ELSE p.tipo_medicamento END$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_viejo, ''))) / length(v_viejo) <> 1 THEN
    RAISE EXCEPTION 'preventa_cotizar no tiene el trozo esperado, no se toca';
  END IF;
  EXECUTE replace(v_def, v_viejo, v_nuevo);
END $$;
