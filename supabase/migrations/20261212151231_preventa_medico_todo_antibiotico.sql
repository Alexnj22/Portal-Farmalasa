SET lock_timeout = '5s';
-- Ola de la venta (9): el médico se exige para TODO antibiótico
-- (`es_antibiotico`, sea cual sea la forma) más lo que va al libro bajo
-- receta. El libro no es «todo antibiótico» (moléculas de SRS + inyectables):
-- con sólo `va_al_libro`, una amoxicilina oral salía sin médico.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_directa_preparar(uuid,bigint,bigint,text,text,jsonb,bigint,text,text,integer,numeric,bigint,numeric,bigint)'::regprocedure);
  v_viejo text := $q$       WHERE public.va_al_libro(dc.clase, p.es_antibiotico)) THEN
    RAISE EXCEPTION 'Falta el médico que recetó.';$q$;
  v_nuevo text := $q$       WHERE coalesce(p.es_antibiotico, false) OR public.va_al_libro(dc.clase, p.es_antibiotico)) THEN
    RAISE EXCEPTION 'Falta el médico que recetó.';$q$;
BEGIN
  IF position(v_viejo in v_def) = 0 THEN
    RAISE EXCEPTION 'preventa_directa_preparar no tiene la regla esperada: no se toca';
  END IF;
  EXECUTE replace(v_def, v_viejo, v_nuevo);
END $$;
