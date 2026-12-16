SET lock_timeout = '5s';

-- El teléfono como lector de códigos de la computadora (2026-12-16).
-- Se conecta una vez (QR con un secreto) y manda muchos códigos seguidos. Va
-- aparte de `capturas_de_foto`: aquélla es de un solo uso y abrir una apaga las
-- anteriores, así que una foto a medio conteo apagaría el lector.
CREATE TABLE IF NOT EXISTS public.lector_remoto (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  secreto_hash text NOT NULL UNIQUE,
  abierto_por uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  telefono_hash text,                 -- el primero que abre el enlace lo toma
  vence_el timestamptz NOT NULL,
  cerrado_el timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lector_remoto_abierto_por_idx ON public.lector_remoto (abierto_por);

-- Una fila por lectura. `clave` la pone el teléfono: repetirla es un reintento,
-- no otra lectura. El mismo código con otra clave sí cuenta dos veces.
CREATE TABLE IF NOT EXISTS public.lector_remoto_lecturas (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lector_id uuid NOT NULL REFERENCES public.lector_remoto(id) ON DELETE CASCADE,
  para uuid NOT NULL,                 -- quien abrió el lector (para el RLS y el aviso en vivo)
  clave uuid NOT NULL,
  codigo text NOT NULL CHECK (codigo ~ '^[A-Za-z0-9 ./+$%()_:*#\x1D-]{1,100}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lector_id, clave)
);
CREATE INDEX IF NOT EXISTS lector_remoto_lecturas_lector_idx ON public.lector_remoto_lecturas (lector_id, id);

ALTER TABLE public.lector_remoto ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lector_remoto_lecturas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS lector_remoto_select ON public.lector_remoto;
CREATE POLICY lector_remoto_select ON public.lector_remoto FOR SELECT TO authenticated
  USING (abierto_por = (SELECT auth_employee_id()) AND (SELECT auth_no_bloqueado()));
DROP POLICY IF EXISTS lector_remoto_lecturas_select ON public.lector_remoto_lecturas;
CREATE POLICY lector_remoto_lecturas_select ON public.lector_remoto_lecturas FOR SELECT TO authenticated
  USING (para = (SELECT auth_employee_id()) AND (SELECT auth_no_bloqueado()));
REVOKE ALL ON public.lector_remoto, public.lector_remoto_lecturas FROM anon, authenticated;
GRANT SELECT (id, abierto_por, vence_el, cerrado_el, created_at) ON public.lector_remoto TO authenticated;
GRANT SELECT ON public.lector_remoto_lecturas TO authenticated;

DO $mig$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'lector_remoto_lecturas') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.lector_remoto_lecturas;
  END IF;
END $mig$;

CREATE OR REPLACE FUNCTION public.lector_remoto_hash(p text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'extensions'
AS $function$ SELECT encode(extensions.digest(upper(regexp_replace(coalesce(p, ''), '\s', '', 'g')), 'sha256'), 'hex') $function$;

-- ── La computadora ────────────────────────────────────────────────────────
-- Cualquier persona con ficha y sesión: el lector sólo le escribe a ella misma.
CREATE OR REPLACE FUNCTION public.lector_remoto_abrir()
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c_alfabeto constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  v_yo uuid := auth_employee_id(); v_bytes bytea := extensions.gen_random_bytes(16); v_secreto text := ''; v_l lector_remoto;
BEGIN
  IF v_yo IS NULL OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  FOR i IN 0..15 LOOP v_secreto := v_secreto || substr(c_alfabeto, 1 + get_byte(v_bytes, i) % length(c_alfabeto), 1); END LOOP;
  -- Un solo lector vivo por persona.
  UPDATE lector_remoto SET cerrado_el = now() WHERE abierto_por = v_yo AND cerrado_el IS NULL;
  INSERT INTO lector_remoto (secreto_hash, abierto_por, vence_el)
  VALUES (lector_remoto_hash(v_secreto), v_yo, now() + interval '5 minutes') RETURNING * INTO v_l;
  RETURN json_build_object('ok', true, 'id', v_l.id, 'secreto', v_secreto, 'vence_el', v_l.vence_el);
END $function$;

-- 5 minutos más cada vez, hasta 10 horas desde que se abrió.
CREATE OR REPLACE FUNCTION public.lector_remoto_renovar(p_id uuid)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_l lector_remoto;
BEGIN
  UPDATE lector_remoto SET vence_el = least(now() + interval '5 minutes', created_at + interval '10 hours')
   WHERE id = p_id AND abierto_por = auth_employee_id() AND cerrado_el IS NULL AND vence_el > now() AND auth_no_bloqueado()
  RETURNING * INTO v_l;
  IF NOT FOUND THEN RETURN json_build_object('ok', false); END IF;
  RETURN json_build_object('ok', true, 'vence_el', v_l.vence_el, 'conectado', v_l.telefono_hash IS NOT NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.lector_remoto_cerrar(p_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  UPDATE lector_remoto SET cerrado_el = coalesce(cerrado_el, now()) WHERE id = p_id AND abierto_por = auth_employee_id();
  IF FOUND THEN DELETE FROM lector_remoto_lecturas WHERE lector_id = p_id; END IF;
END $function$;

-- ── El teléfono, sin sesión ───────────────────────────────────────────────
-- Una sola función: conectarse, mandar y preguntar si sigue abierto (lista
-- vacía). Nunca devuelve lecturas ni de quién es. `estado`: abierto, cerrado,
-- vencido, ocupado (otro teléfono), espera (va demasiado rápido), no_existe.
CREATE OR REPLACE FUNCTION public.lector_remoto_mandar(p_secreto text, p_telefono uuid, p_lecturas jsonb DEFAULT '[]'::jsonb)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_l lector_remoto; v_tel text := lector_remoto_hash(p_telefono::text); v_estado text; v_ok json; v_mal json;
BEGIN
  IF p_telefono IS NULL OR jsonb_typeof(p_lecturas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lecturas) > 50 THEN
    RETURN json_build_object('ok', false, 'estado', 'no_valido');
  END IF;
  SELECT * INTO v_l FROM lector_remoto WHERE secreto_hash = lector_remoto_hash(p_secreto) FOR UPDATE;
  v_estado := CASE WHEN NOT FOUND THEN 'no_existe'
                   WHEN v_l.telefono_hash IS NOT NULL AND v_l.telefono_hash <> v_tel THEN 'ocupado'
                   WHEN v_l.cerrado_el IS NOT NULL THEN 'cerrado'
                   WHEN v_l.vence_el <= now() THEN 'vencido'
                   WHEN jsonb_array_length(p_lecturas) > 0 AND (SELECT count(*) FROM lector_remoto_lecturas
                          WHERE lector_id = v_l.id AND created_at > now() - interval '1 minute') >= 300 THEN 'espera'
                   ELSE 'abierto' END;
  IF v_estado <> 'abierto' THEN RETURN json_build_object('ok', false, 'estado', v_estado); END IF;
  IF v_l.telefono_hash IS NULL THEN UPDATE lector_remoto SET telefono_hash = v_tel WHERE id = v_l.id; END IF;

  -- Lo que no es un código de barras se devuelve como rechazado y no traba lo demás.
  WITH x AS (
    SELECT e->>'clave' clave, btrim(e->>'codigo') codigo, k,
           coalesce(e->>'clave' ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
                    AND btrim(e->>'codigo') ~ '^[A-Za-z0-9 ./+$%()_:*#\x1D-]{1,100}$', false) sirve
      FROM jsonb_array_elements(p_lecturas) WITH ORDINALITY t(e, k)
  ), i AS (
    INSERT INTO lector_remoto_lecturas (lector_id, para, clave, codigo)
    SELECT v_l.id, v_l.abierto_por, clave::uuid, codigo FROM x WHERE sirve ORDER BY k
    ON CONFLICT (lector_id, clave) DO NOTHING
  )
  SELECT coalesce(json_agg(clave ORDER BY k) FILTER (WHERE sirve), '[]'), coalesce(json_agg(clave ORDER BY k) FILTER (WHERE NOT sirve), '[]')
    INTO v_ok, v_mal FROM x;
  RETURN json_build_object('ok', true, 'estado', 'abierto', 'recibidas', v_ok, 'rechazadas', v_mal);
END $function$;

REVOKE EXECUTE ON FUNCTION public.lector_remoto_hash(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.lector_remoto_abrir() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.lector_remoto_renovar(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.lector_remoto_cerrar(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.lector_remoto_mandar(text, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lector_remoto_abrir() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lector_remoto_renovar(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lector_remoto_cerrar(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lector_remoto_mandar(text, uuid, jsonb) TO anon, authenticated, service_role;

-- Lo que nadie cerró se borra al día siguiente, 01:25 SV.
SELECT cron.unschedule('purgar-lectores-remotos-daily') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purgar-lectores-remotos-daily');
SELECT cron.schedule('purgar-lectores-remotos-daily', '25 7 * * *', $cron$DELETE FROM public.lector_remoto WHERE vence_el < now() - interval '1 hour'$cron$);

NOTIFY pgrst, 'reload schema';
