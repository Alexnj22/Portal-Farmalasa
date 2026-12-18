-- Avisos con formato, fotos y «fijo en pantalla» separado de la prioridad.
--
-- Pedido del usuario (2026-12-18): «quiero que sean mas customizable, negritas
-- en areas, colores, fotos, y que tenga la opcion un aviso normal que salga
-- fijo en pantalla (como el urgente) pero sin ser urgente. y que en movil de
-- igual forma salga fijo en pantalla, no solo notificacion.» Decisiones del
-- usuario: «fijo» viene marcado al crear; los existentes quedan fijos; urgente
-- obliga fijo (lo fuerza la base).
--
-- 1. `fijo`: el aviso sale a pantalla completa hasta «Entendido» (portal, app
--    y marcador). Hoy TODO aviso escrito por una persona salía así; el default
--    `true` conserva eso para los existentes y para quien no mande la columna.
-- 2. `contenido`: bloques en JSON, NUNCA HTML (lo pintan portal, app y quizá un
--    correo). Lo valida `aviso_contenido_valido` en un CHECK: lo que no
--    cumple, no entra. `message` lo rellena el trigger con el texto plano, así
--    la notificación, el marcador y los clientes viejos siguen igual. Con
--    `contenido` null el aviso es el de siempre (texto plano en `message`).
--
--      [{"tipo":"parrafo"|"titulo", "partes":[PARTE…]},
--       {"tipo":"lista", "items":[[PARTE…], …]},
--       {"tipo":"imagen", "ruta":"<employee_id>/<uuid>.<ext>", "pie":"…"?}]
--      PARTE = {"texto":"…", "negrita":true?, "tono":"success"|"warning"|"danger"|"info"|"neutral"?}
--
--    Los tonos son los del Badge del portal: una lista cerrada, no un color.
-- 3. `imagenes`: las rutas de las fotos (las llena el trigger) en el bucket
--    privado `avisos`. Ve una foto quien ve un aviso que la nombra: la policy
--    del bucket pregunta a `announcements` con el RLS de quien mira, o sea la
--    misma audiencia, sin copiarla.
-- 4. `mis_avisos_fijos()`: los fijos sin leer de quien llama, para la app al
--    abrir y al volver, sin bajar la tabla entera.
SET lock_timeout = '5s';

-- ── El validador ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.aviso_parte_valida(p jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_typeof(p) = 'object'
     AND (SELECT bool_and(k IN ('texto', 'negrita', 'tono')) FROM jsonb_object_keys(p) k)
     AND jsonb_typeof(p->'texto') = 'string'
     AND length(p->>'texto') BETWEEN 1 AND 2000
     AND (NOT p ? 'negrita' OR jsonb_typeof(p->'negrita') = 'boolean')
     AND (NOT p ? 'tono' OR (p->>'tono') IN ('success', 'warning', 'danger', 'info', 'neutral'));
$function$;

CREATE OR REPLACE FUNCTION public.aviso_partes_validas(p jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_typeof(p) = 'array' AND jsonb_array_length(p) BETWEEN 1 AND 50
     AND (SELECT bool_and(public.aviso_parte_valida(x)) FROM jsonb_array_elements(p) x);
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
    CASE b->>'tipo'
      WHEN 'parrafo', 'titulo' THEN
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(b) k WHERE k NOT IN ('tipo', 'partes'))
           OR NOT public.aviso_partes_validas(b->'partes') THEN RETURN false; END IF;
      WHEN 'lista' THEN
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(b) k WHERE k NOT IN ('tipo', 'items'))
           OR jsonb_typeof(b->'items') <> 'array' OR jsonb_array_length(b->'items') NOT BETWEEN 1 AND 30
           OR NOT (SELECT bool_and(public.aviso_partes_validas(i)) FROM jsonb_array_elements(b->'items') i) THEN RETURN false; END IF;
      WHEN 'imagen' THEN
        v_fotos := v_fotos + 1;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(b) k WHERE k NOT IN ('tipo', 'ruta', 'pie'))
           OR jsonb_typeof(b->'ruta') <> 'string'
           OR (b->>'ruta') !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$'
           OR (b ? 'pie' AND (jsonb_typeof(b->'pie') <> 'string' OR length(b->>'pie') > 300)) THEN RETURN false; END IF;
      ELSE RETURN false;
    END CASE;
  END LOOP;
  RETURN v_fotos <= 6;
END $function$;

-- El texto plano del contenido: lo que lee la notificación, el marcador y
-- cualquier cliente que no sepa pintar bloques.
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
             ELSE (SELECT string_agg(p->>'texto', '' ORDER BY o) FROM jsonb_array_elements(b->'partes') WITH ORDINALITY s(p, o))
           END, E'\n\n' ORDER BY n)
    FROM jsonb_array_elements(c) WITH ORDINALITY t(b, n);
$function$;

-- ── Las columnas ─────────────────────────────────────────────────────────
ALTER TABLE public.announcements
  ADD COLUMN IF NOT EXISTS fijo boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS contenido jsonb,
  ADD COLUMN IF NOT EXISTS imagenes text[] NOT NULL DEFAULT '{}';

ALTER TABLE public.announcements DROP CONSTRAINT IF EXISTS announcements_contenido_valido;
ALTER TABLE public.announcements ADD CONSTRAINT announcements_contenido_valido
  CHECK (public.aviso_contenido_valido(contenido));
-- Urgente obliga fijo (decisión del usuario). El trigger lo pone; el CHECK
-- impide que un UPDATE directo lo deshaga.
ALTER TABLE public.announcements DROP CONSTRAINT IF EXISTS announcements_urgente_es_fijo;
ALTER TABLE public.announcements ADD CONSTRAINT announcements_urgente_es_fijo
  CHECK (priority <> 'URGENT' OR fijo);

CREATE INDEX IF NOT EXISTS announcements_imagenes_gin ON public.announcements USING gin (imagenes);

CREATE OR REPLACE FUNCTION public.announcements_preparar()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.priority = 'URGENT' THEN NEW.fijo := true; END IF;
  IF NEW.contenido IS NOT NULL THEN
    NEW.message  := coalesce(nullif(btrim(public.aviso_texto_plano(NEW.contenido)), ''), NEW.message, '');
    NEW.imagenes := coalesce((SELECT array_agg(b->>'ruta' ORDER BY n) FROM jsonb_array_elements(NEW.contenido) WITH ORDINALITY t(b, n)
                               WHERE b->>'tipo' = 'imagen'), '{}');
  ELSE
    NEW.imagenes := '{}';
  END IF;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_announcements_preparar ON public.announcements;
CREATE TRIGGER trg_announcements_preparar BEFORE INSERT OR UPDATE OF contenido, priority, fijo, message ON public.announcements
  FOR EACH ROW EXECUTE FUNCTION public.announcements_preparar();

-- ── Las fotos ────────────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('avisos', 'avisos', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

-- La ruta es `<employee_id de quien sube>/<archivo>`. Sube quien publica avisos.
DROP POLICY IF EXISTS avisos_fotos_insert ON storage.objects;
CREATE POLICY avisos_fotos_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'avisos'
              AND (storage.foldername(name))[1] = ((SELECT public.auth_employee_id()))::text
              AND (SELECT public.auth_has_module_permission('announcements', 'can_edit')));
-- Mira quien la subió, o quien ve un aviso que la nombra: la subconsulta pasa
-- por el RLS de `announcements` (la audiencia) de quien mira.
DROP POLICY IF EXISTS avisos_fotos_select ON storage.objects;
CREATE POLICY avisos_fotos_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'avisos'
         AND ((storage.foldername(name))[1] = ((SELECT public.auth_employee_id()))::text
              OR EXISTS (SELECT 1 FROM public.announcements a WHERE a.imagenes @> ARRAY[name])));
DROP POLICY IF EXISTS avisos_fotos_delete ON storage.objects;
CREATE POLICY avisos_fotos_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'avisos'
         AND (storage.foldername(name))[1] = ((SELECT public.auth_employee_id()))::text
         AND (SELECT public.auth_has_module_permission('announcements', 'can_edit')));

-- ── Los fijos sin leer de quien entra ────────────────────────────────────
-- INVOKER: el RLS decide qué filas existen; además se exige la audiencia
-- PROPIA (la policy deja ver todo a quien administra avisos, y eso no lo hace
-- destinatario). Misma regla que `avisosParaConfirmar`: escritos por una
-- persona, publicados, sin archivar y sin leer. Urgentes primero, después del
-- más viejo al más nuevo.
CREATE OR REPLACE FUNCTION public.mis_avisos_fijos()
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_emp  uuid := (SELECT public.auth_employee_id());
  v_sala text := ((SELECT public.auth_employee_branch_id()))::text;
  v_rol  text := (SELECT r.name FROM public.roles r WHERE r.id = (SELECT public.auth_employee_role_id()));
BEGIN
  IF v_emp IS NULL THEN RETURN '[]'::json; END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object(
            'id', a.id, 'title', a.title, 'message', a.message, 'contenido', a.contenido,
            'imagenes', a.imagenes, 'priority', a.priority, 'fijo', a.fijo,
            'target_type', a.target_type, 'created_by', a.created_by, 'created_at', a.created_at,
            'edited_at', a.edited_at, 'metadata', a.metadata)
          ORDER BY (a.priority = 'URGENT') DESC, a.created_at), '[]'::json)
     FROM public.announcements a
    WHERE a.fijo AND NOT a.is_archived AND a.created_by IS NOT NULL
      AND (a.scheduled_for IS NULL OR a.scheduled_for <= now())
      AND (a.target_type = 'GLOBAL'
           OR (a.target_type = 'BRANCH' AND (a.target_value #>> '{}') = v_sala)
           OR (a.target_type = 'ROLE' AND (a.target_value #>> '{}') = v_rol)
           OR (a.target_type = 'EMPLOYEE' AND a.target_value @> to_jsonb(v_emp::text)))
      AND NOT (a.read_by @> jsonb_build_array(jsonb_build_object('employeeId', v_emp::text)))
      AND NOT (a.read_by @> to_jsonb(ARRAY[v_emp::text])));
END $function$;

REVOKE EXECUTE ON FUNCTION public.aviso_parte_valida(jsonb), public.aviso_partes_validas(jsonb),
  public.aviso_contenido_valido(jsonb), public.aviso_texto_plano(jsonb), public.announcements_preparar(),
  public.mis_avisos_fijos() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aviso_parte_valida(jsonb), public.aviso_partes_validas(jsonb),
  public.aviso_contenido_valido(jsonb), public.aviso_texto_plano(jsonb),
  public.mis_avisos_fijos() TO authenticated, service_role;
