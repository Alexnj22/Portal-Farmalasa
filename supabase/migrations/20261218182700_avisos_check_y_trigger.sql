-- Avisos: dos arreglos de Revisión sobre 20261218181719_avisos_formato_fijo_fotos.
--
-- 1. El CHECK dejaba pasar `[{"tipo":"parrafo","partes":[{}]}]` y
--    `[{"tipo":"imagen"}]`: `bool_and` sobre cero filas y las comparaciones
--    contra una clave ausente dan NULL, y un IF con NULL no entra (y un CHECK
--    con NULL pasa). Ahora cada pregunta es true o false, nunca NULL.
-- 2. El trigger reescribía `message` en todo UPDATE de un aviso con
--    `contenido`: una edición del texto hecha desde una pantalla vieja se
--    perdía sin aviso. Ahora sólo al crear o cuando cambia `contenido`.
--
-- Anotado, sin cambiar: `mis_avisos_fijos` resuelve ROLE con el cargo de
-- `auth_employee_role_id()` (el de apoyo si lo hay), sin el cargo secundario,
-- igual que la policy `announcements_audience` y `marcar_aviso_leido`. Si
-- algún día la audiencia mira el secundario, se mueven los tres juntos.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.aviso_parte_valida(p jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(
       jsonb_typeof(p) = 'object'
       AND coalesce((SELECT bool_and(k IN ('texto', 'negrita', 'tono')) FROM jsonb_object_keys(p) k), false)
       AND coalesce(jsonb_typeof(p->'texto') = 'string', false)
       AND coalesce(length(p->>'texto') BETWEEN 1 AND 2000, false)
       AND (NOT p ? 'negrita' OR coalesce(jsonb_typeof(p->'negrita') = 'boolean', false))
       AND (NOT p ? 'tono' OR coalesce((p->>'tono') IN ('success', 'warning', 'danger', 'info', 'neutral'), false)),
     false);
$function$;

CREATE OR REPLACE FUNCTION public.aviso_partes_validas(p jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(
       jsonb_typeof(p) = 'array' AND jsonb_array_length(p) BETWEEN 1 AND 50
       AND coalesce((SELECT bool_and(public.aviso_parte_valida(x)) FROM jsonb_array_elements(p) x), false),
     false);
$function$;

CREATE OR REPLACE FUNCTION public.aviso_contenido_valido(c jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  b jsonb;
  v_fotos int := 0;
BEGIN
  IF c IS NULL THEN RETURN true; END IF;
  IF jsonb_typeof(c) <> 'array' OR jsonb_array_length(c) NOT BETWEEN 1 AND 60 THEN RETURN false; END IF;
  IF length(c::text) > 40000 THEN RETURN false; END IF;
  FOR b IN SELECT x FROM jsonb_array_elements(c) x LOOP
    IF jsonb_typeof(b) <> 'object' THEN RETURN false; END IF;
    -- Cada condición de rechazo se evalúa como «¿está bien?» con coalesce a
    -- false: una clave ausente nunca se cuela como NULL.
    CASE b->>'tipo'
      WHEN 'parrafo', 'titulo' THEN
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(b) k WHERE k NOT IN ('tipo', 'partes'))
           OR NOT public.aviso_partes_validas(b->'partes') THEN RETURN false; END IF;
      WHEN 'lista' THEN
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(b) k WHERE k NOT IN ('tipo', 'items'))
           OR NOT coalesce(jsonb_typeof(b->'items') = 'array' AND jsonb_array_length(b->'items') BETWEEN 1 AND 30, false)
           OR NOT coalesce((SELECT bool_and(public.aviso_partes_validas(i)) FROM jsonb_array_elements(b->'items') i), false)
        THEN RETURN false; END IF;
      WHEN 'imagen' THEN
        v_fotos := v_fotos + 1;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(b) k WHERE k NOT IN ('tipo', 'ruta', 'pie'))
           OR coalesce(jsonb_typeof(b->'ruta'), '') <> 'string'
           OR coalesce(b->>'ruta', '') !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$'
           OR (b ? 'pie' AND NOT coalesce(jsonb_typeof(b->'pie') = 'string' AND length(b->>'pie') <= 300, false))
        THEN RETURN false; END IF;
      ELSE RETURN false;
    END CASE;
  END LOOP;
  RETURN v_fotos <= 6;
END $function$;

CREATE OR REPLACE FUNCTION public.announcements_preparar()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.priority = 'URGENT' THEN NEW.fijo := true; END IF;
  -- `message` e `imagenes` salen de `contenido` sólo al crear o cuando
  -- `contenido` cambia. Una edición del texto sola (pantalla vieja) se respeta.
  IF TG_OP = 'INSERT' OR NEW.contenido IS DISTINCT FROM OLD.contenido THEN
    IF NEW.contenido IS NOT NULL THEN
      NEW.message  := coalesce(nullif(btrim(public.aviso_texto_plano(NEW.contenido)), ''), NEW.message, '');
      NEW.imagenes := coalesce((SELECT array_agg(b->>'ruta' ORDER BY n) FROM jsonb_array_elements(NEW.contenido) WITH ORDINALITY t(b, n)
                                 WHERE b->>'tipo' = 'imagen'), '{}');
    ELSE
      NEW.imagenes := '{}';
    END IF;
  END IF;
  RETURN NEW;
END $function$;

-- Re-validar lo que ya está guardado con el CHECK nuevo (hoy no hay ningún
-- aviso con contenido; si hubiera uno malo, la migración falla y se ve).
ALTER TABLE public.announcements DROP CONSTRAINT IF EXISTS announcements_contenido_valido;
ALTER TABLE public.announcements ADD CONSTRAINT announcements_contenido_valido
  CHECK (public.aviso_contenido_valido(contenido));
