SET lock_timeout = '5s';
-- Ola de la venta (9), decisión del usuario (2026-12-12): el médico se pide
-- SÓLO para lo que el producto marca como venta bajo receta —el `bajo_receta`
-- de la línea de `preventa_cotizar`: es_antibiotico OR requiere_receta—. No
-- por principio activo ni por ir al libro: manda la marca del producto (eligió
-- no marcar los 81 con principio de antibiótico sin `es_antibiotico`).
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_directa_preparar(uuid,bigint,bigint,text,text,jsonb,bigint,text,text,integer,numeric,bigint,numeric,bigint,bigint)'::regprocedure);
  v_viejo text := $q$        JOIN public.products p ON p.id = (x->>'producto_id')::int
        LEFT JOIN public.dispensacion_clases dc ON dc.erp_product_id = p.id
       WHERE coalesce(p.es_antibiotico, false) OR public.va_al_libro(dc.clase, p.es_antibiotico)) THEN$q$;
  v_nuevo text := $q$        JOIN public.products p ON p.id = (x->>'producto_id')::int
       WHERE coalesce(p.es_antibiotico, false) OR coalesce(p.requiere_receta, false)) THEN$q$;
BEGIN
  IF position(v_viejo in v_def) = 0 THEN
    RAISE EXCEPTION 'preventa_directa_preparar no tiene la regla esperada: no se toca';
  END IF;
  v_def := replace(v_def, v_viejo, v_nuevo);
  -- El comentario de arriba dice lo mismo que la regla nueva.
  v_def := replace(v_def, $q$  -- (antibiótico o bajo receta, `va_al_libro`) lleva el médico que recetó. Se$q$,
                          $q$  -- (decisión del usuario 2026-12-12: SÓLO lo que el producto marca bajo receta,
  -- es_antibiotico o requiere_receta; no por principio ni por libro) lleva el médico que recetó. Se$q$);
  v_def := replace(v_def, $q$-- Ola de la venta (9, usuario 2026-12-11): lo que va al libro bajo receta$q$,
                          $q$-- Ola de la venta (9, usuario 2026-12-11): lo que se vende bajo receta$q$);
  EXECUTE v_def;
END $$;
UPDATE public.security_config
   SET nota = 'Ola de la venta (9): lo que el producto marca como venta bajo receta (es_antibiotico o requiere_receta) lleva el médico que recetó. observar = la venta sale sin médico, como antes; exigir = preventa_directa_preparar no envía sin médico. Pasar a exigir con la pantalla de la 3.0.'
 WHERE key = 'preventa_medico_libro';
