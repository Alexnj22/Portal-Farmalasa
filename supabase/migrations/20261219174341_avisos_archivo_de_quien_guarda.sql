-- Avisos: un archivo nuevo del aviso tiene que estar en la carpeta de quien lo
-- guarda (2026-12-19, nota de Revisión). La policy de lectura del bucket abre
-- todo lo que esté en `imagenes` de un aviso visible: sin esta guarda, quien
-- puede publicar podría nombrar la ruta de un archivo ajeno (de otro aviso
-- todavía no publicado) y abrirlo para todos. Lo que ya estaba en el aviso se
-- respeta: editar un aviso de otra persona no obliga a resubir sus archivos.
-- El servidor (sin empleado) no se frena.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.announcements_preparar()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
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
    IF v_yo IS NOT NULL AND EXISTS (
         SELECT 1 FROM unnest(NEW.imagenes) r
          WHERE split_part(r, '/', 1) <> v_yo::text
            AND (TG_OP = 'INSERT' OR NOT (r = ANY (coalesce(OLD.imagenes, '{}'))))) THEN
      RAISE EXCEPTION 'Uno de los archivos no lo subiste tú. Súbelo de nuevo desde aquí.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $function$;