-- Avisos con documento adjunto (pedido del usuario, 2026-12-19): «agrega la
-- opcion de agregar un documento, pdf, excel, word, texto, etc. asi si agrego
-- un memorando, se ve, si es un memo, que quede anexado como memo, y que se
-- vea completo».
--
-- Bloque nuevo en `contenido`:
--   {tipo:'documento', ruta, nombre, mime, tamano, clase, vista?}
--   · ruta  <empleado>/<uuid>.<pdf|docx|doc|xlsx|xls|csv|txt> en el bucket avisos
--   · clase lo que el documento ES: memorando, circular, reglamento, formulario, otro
--   · vista (opcional) <empleado>/<uuid>.json: la versión legible (bloques de
--     texto o tabla) que arma quien lo sube, para Word y Excel. Nunca HTML.
-- Hasta 5 documentos por aviso.
--
-- Leer: la policy `avisos_fotos_select` ya abre todo objeto listado en
-- `announcements.imagenes` de un aviso que la persona ve (el EXISTS corre con
-- el RLS de quien lee). El trigger ahora agrega ahí la ruta del documento y la
-- de su vista: la policy no cambia y nadie lee un documento de un aviso que no
-- le toca.
SET lock_timeout = '5s';

UPDATE storage.buckets
   SET file_size_limit = 15728640,   -- 15 MB
       allowed_mime_types = ARRAY[
         'image/jpeg', 'image/png', 'image/webp',
         'application/pdf',
         'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         'application/msword',
         'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
         'application/vnd.ms-excel',
         'text/csv',
         'text/plain',
         'application/json']
 WHERE id = 'avisos';

CREATE OR REPLACE FUNCTION public.aviso_contenido_valido(c jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  b jsonb;
  v_fotos int := 0;
  v_docs int := 0;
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
      WHEN 'documento' THEN
        v_docs := v_docs + 1;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(b) k
                    WHERE k NOT IN ('tipo', 'ruta', 'nombre', 'mime', 'tamano', 'clase', 'vista'))
           OR coalesce(jsonb_typeof(b->'ruta'), '') <> 'string'
           OR coalesce(b->>'ruta', '') !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(pdf|docx|doc|xlsx|xls|csv|txt)$'
           OR NOT coalesce(jsonb_typeof(b->'nombre') = 'string' AND length(btrim(b->>'nombre')) BETWEEN 1 AND 200, false)
           OR NOT coalesce(b->>'mime' IN (
                'application/pdf',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'application/msword',
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'application/vnd.ms-excel', 'text/csv', 'text/plain'), false)
           OR NOT coalesce(jsonb_typeof(b->'tamano') = 'number'
                           AND (b->>'tamano')::numeric > 0 AND (b->>'tamano')::numeric <= 15728640, false)
           OR NOT coalesce(b->>'clase' IN ('memorando', 'circular', 'reglamento', 'formulario', 'otro'), false)
           OR (b ? 'vista' AND NOT coalesce(jsonb_typeof(b->'vista') = 'string'
                 AND b->>'vista' ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.json$', false))
        THEN RETURN false; END IF;
      ELSE RETURN false;
    END CASE;
  END LOOP;
  RETURN v_fotos <= 6 AND v_docs <= 5;
END $function$;

CREATE OR REPLACE FUNCTION public.aviso_texto_plano(c jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT string_agg(
           CASE b->>'tipo'
             WHEN 'lista' THEN (SELECT string_agg('• ' || (SELECT string_agg(p->>'texto', '' ORDER BY o2)
                                                          FROM jsonb_array_elements(i) WITH ORDINALITY q(p, o2)),
                                                 E'\n' ORDER BY o1)
                                  FROM jsonb_array_elements(b->'items') WITH ORDINALITY r(i, o1))
             WHEN 'imagen' THEN '(Foto' || coalesce(': ' || nullif(btrim(b->>'pie'), ''), '') || ')'
             -- El documento se nombra por lo que ES: «(Memorando: Horario de diciembre.pdf)».
             WHEN 'documento' THEN '(' || CASE b->>'clase'
                                            WHEN 'memorando' THEN 'Memorando' WHEN 'circular' THEN 'Circular'
                                            WHEN 'reglamento' THEN 'Reglamento' WHEN 'formulario' THEN 'Formulario'
                                            ELSE 'Documento' END
                                   || coalesce(': ' || nullif(btrim(b->>'nombre'), ''), '') || ')'
             ELSE (SELECT string_agg(p->>'texto', '' ORDER BY o) FROM jsonb_array_elements(b->'partes') WITH ORDINALITY s(p, o))
           END, E'\n\n' ORDER BY n)
    FROM jsonb_array_elements(c) WITH ORDINALITY t(b, n);
$function$;

CREATE OR REPLACE FUNCTION public.announcements_preparar()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.priority = 'URGENT' THEN NEW.fijo := true; END IF;
  -- `message` e `imagenes` salen de `contenido` sólo al crear o cuando
  -- `contenido` cambia. Una edición del texto sola (pantalla vieja) se respeta.
  -- `imagenes` es la lista de archivos del aviso que la policy de lectura del
  -- bucket abre: fotos, documentos y la vista legible de cada documento.
  IF TG_OP = 'INSERT' OR NEW.contenido IS DISTINCT FROM OLD.contenido THEN
    IF NEW.contenido IS NOT NULL THEN
      NEW.message  := coalesce(nullif(btrim(public.aviso_texto_plano(NEW.contenido)), ''), NEW.message, '');
      NEW.imagenes := coalesce((SELECT array_agg(r ORDER BY n, k)
                                  FROM jsonb_array_elements(NEW.contenido) WITH ORDINALITY t(b, n)
                                  CROSS JOIN LATERAL (VALUES (1, b->>'ruta'), (2, b->>'vista')) v(k, r)
                                 WHERE b->>'tipo' IN ('imagen', 'documento') AND r IS NOT NULL), '{}');
    ELSE
      NEW.imagenes := '{}';
    END IF;
  END IF;
  RETURN NEW;
END $function$;