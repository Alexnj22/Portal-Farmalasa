-- errores_portal: toda falla queda anotada y le llega al usuario agrupada.
-- Aprobado por el usuario («SI NO SUBE EL USO DE MEMORIA SI.»), vía Integración, 2026-12-21.
SET lock_timeout = '5s';

-- ── 1 · Dónde se anota ──────────────────────────────────────────────────────
-- Una fila por falla DISTINTA de una persona en un minuto: la misma falla
-- repetida dentro de 60 s suma `veces` en vez de insertar (una pantalla en un
-- bucle no llena la tabla). `huella` agrupa lo que es «la misma falla» aunque
-- cambien números o ids dentro del mensaje.
CREATE TABLE public.errores_portal (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  ultimo_at   timestamptz NOT NULL DEFAULT now(),
  veces       integer     NOT NULL DEFAULT 1,
  origen      text        NOT NULL CHECK (origen IN ('pantalla', 'funcion')),
  employee_id uuid,                       -- NULL = cron o función sin sesión
  branch_id   bigint,
  pantalla    text        NOT NULL,       -- ruta o nombre de la función
  accion      text        NOT NULL DEFAULT '',
  mensaje     text        NOT NULL,
  detalle     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  huella      text        NOT NULL
);
CREATE INDEX errores_portal_huella_idx   ON public.errores_portal (huella, ultimo_at DESC);
CREATE INDEX errores_portal_employee_idx ON public.errores_portal (employee_id, created_at DESC);
CREATE INDEX errores_portal_created_idx  ON public.errores_portal (created_at);
ALTER TABLE public.errores_portal ENABLE ROW LEVEL SECURITY;
-- Leer: quien administra el sistema. Escribir: sólo por las funciones de abajo.
CREATE POLICY errores_portal_select ON public.errores_portal FOR SELECT TO authenticated
  USING ((SELECT public.auth_can_edit_any(ARRAY['auditview'])));

-- Quién recibe el aviso. Tabla y no un id en el código: hoy es una persona,
-- mañana pueden ser dos, y cambiarlo no exige migración.
CREATE TABLE public.errores_destinatarios (
  employee_id uuid PRIMARY KEY REFERENCES public.employees(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.errores_destinatarios ENABLE ROW LEVEL SECURITY;
CREATE POLICY errores_destinatarios_select ON public.errores_destinatarios FOR SELECT TO authenticated
  USING ((SELECT public.auth_can_edit_any(ARRAY['auditview'])));
-- Sólo donde esa ficha existe (en el entorno de pruebas no existe: no-op).
INSERT INTO public.errores_destinatarios (employee_id)
SELECT id FROM public.employees WHERE id = 'bbc796d7-7435-495b-9306-a2115f44a18f'
ON CONFLICT DO NOTHING;

-- Un aviso por huella cada 15 min como mucho; lo que pasa entre medio se cuenta.
CREATE TABLE public.errores_avisos (
  huella          text PRIMARY KEY,
  created_at      timestamptz NOT NULL DEFAULT now(),
  ultimo_aviso_at timestamptz,
  pendientes      integer     NOT NULL DEFAULT 0,
  ejemplo         jsonb       NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE public.errores_avisos ENABLE ROW LEVEL SECURITY;
CREATE POLICY errores_avisos_select ON public.errores_avisos FOR SELECT TO authenticated
  USING ((SELECT public.auth_can_edit_any(ARRAY['auditview'])));

-- ── 2 · La huella ───────────────────────────────────────────────────────────
-- Números, uuids y comillas fuera: «Factura 123 no existe» y «Factura 456 no
-- existe» son la misma falla.
CREATE FUNCTION public.error_huella(p_origen text, p_pantalla text, p_accion text, p_mensaje text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT md5(p_origen || '|' || coalesce(p_pantalla, '') || '|' || coalesce(p_accion, '') || '|' ||
    regexp_replace(regexp_replace(lower(left(coalesce(p_mensaje, ''), 300)),
      '[0-9a-f]{8}-[0-9a-f-]{27}', 'U', 'g'), '[0-9]+([.,][0-9]+)?', 'N', 'g'))
$$;

-- ── 3 · Avisar ──────────────────────────────────────────────────────────────
-- Campana (notifications) + push, al mismo camino que usan los avisos de hoy.
CREATE FUNCTION public.errores_avisar(p_huella text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  a      public.errores_avisos;
  v_dest uuid[];
  v_tit  text;
  v_cue  text;
BEGIN
  SELECT * INTO a FROM public.errores_avisos WHERE huella = p_huella FOR UPDATE;
  IF NOT FOUND OR a.pendientes = 0
     OR (a.ultimo_aviso_at IS NOT NULL AND a.ultimo_aviso_at > now() - interval '15 minutes') THEN
    RETURN false;
  END IF;
  SELECT array_agg(employee_id) INTO v_dest FROM public.errores_destinatarios;
  UPDATE public.errores_avisos SET ultimo_aviso_at = now(), pendientes = 0 WHERE huella = p_huella;
  IF v_dest IS NULL THEN RETURN false; END IF;

  v_tit := 'Falla en ' || coalesce(a.ejemplo->>'pantalla', 'el portal');
  v_cue := left(coalesce(a.ejemplo->>'mensaje', ''), 180)
        || CASE WHEN a.pendientes > 1 THEN ' · ' || a.pendientes || ' veces' ELSE '' END
        || coalesce(' · ' || (a.ejemplo->>'sucursal'), '');
  INSERT INTO public.notifications (recipient_id, type, title, body, link, metadata)
  SELECT d, 'ERROR_PORTAL', v_tit, v_cue, '/auditoria-del-sistema',
         jsonb_build_object('huella', p_huella, 'veces', a.pendientes)
    FROM unnest(v_dest) d;
  PERFORM net.http_post(
    url := public.push_function_url(), headers := public.push_function_headers(),
    body := jsonb_build_object('title', v_tit, 'message', v_cue, 'url', '/auditoria-del-sistema',
                               'urgent', false, 'target_type', 'EMPLOYEE', 'target_value', to_jsonb(v_dest)));
  RETURN true;
END $$;

-- Lo que quedó contado sin avisar (la falla se repitió dentro de los 15 min y
-- después paró). Lo corre tick-minuto cada 5 min, sin cron propio; con la tabla
-- vacía es un SELECT sobre unas pocas filas.
CREATE FUNCTION public.errores_avisar_pendientes()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE r record; n integer := 0;
BEGIN
  FOR r IN SELECT huella FROM public.errores_avisos
            WHERE pendientes > 0 AND ultimo_aviso_at <= now() - interval '15 minutes' LIMIT 20
  LOOP
    IF public.errores_avisar(r.huella) THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

-- ── 4 · Anotar (el corazón) ─────────────────────────────────────────────────
CREATE FUNCTION public._errores_anotar(p_origen text, p_employee uuid, p_branch bigint,
  p_pantalla text, p_accion text, p_mensaje text, p_detalle jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_h    text := public.error_huella(p_origen, p_pantalla, p_accion, p_mensaje);
  v_det  jsonb := coalesce(p_detalle, '{}'::jsonb);
  v_id   bigint;
  v_sala text;
BEGIN
  -- Tope por persona: 20 fallas distintas por minuto. Más que eso es un bucle,
  -- y el bucle ya quedó anotado en las primeras 20.
  IF p_employee IS NOT NULL AND (SELECT count(*) FROM public.errores_portal
       WHERE employee_id = p_employee AND created_at > now() - interval '1 minute') >= 20 THEN
    RETURN false;
  END IF;
  -- Sin datos sensibles y con tamaño acotado.
  v_det := v_det - ARRAY['token','password','clave','dui','nit','nrc','authorization','apikey'];
  IF length(v_det::text) > 4000 THEN
    v_det := jsonb_build_object('recortado', left(v_det::text, 4000));
  END IF;

  -- La misma falla de la misma persona en 60 s: suma, no inserta.
  UPDATE public.errores_portal SET veces = veces + 1, ultimo_at = now()
   WHERE id = (SELECT id FROM public.errores_portal
                WHERE huella = v_h AND employee_id IS NOT DISTINCT FROM p_employee
                  AND ultimo_at > now() - interval '60 seconds'
                ORDER BY ultimo_at DESC LIMIT 1)
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    INSERT INTO public.errores_portal (origen, employee_id, branch_id, pantalla, accion, mensaje, detalle, huella)
    VALUES (p_origen, p_employee, p_branch, left(p_pantalla, 120), left(coalesce(p_accion, ''), 120),
            left(p_mensaje, 1000), v_det, v_h);
  END IF;

  SELECT name INTO v_sala FROM public.branches WHERE id = p_branch;
  INSERT INTO public.errores_avisos (huella, pendientes, ejemplo)
  VALUES (v_h, 1, jsonb_build_object('pantalla', p_pantalla, 'mensaje', left(p_mensaje, 300), 'sucursal', v_sala))
  ON CONFLICT (huella) DO UPDATE SET pendientes = errores_avisos.pendientes + 1, ejemplo = EXCLUDED.ejemplo;
  -- En línea: si hace 15 min que no se avisa esta falla, sale ya.
  PERFORM public.errores_avisar(v_h);
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  -- Anotar una falla nunca puede ser otra falla para quien la sufrió.
  RAISE WARNING 'errores_portal: no se anotó: %', SQLERRM;
  RETURN false;
END $$;

-- Desde la pantalla: la firma sale de la sesión, nunca del cliente.
-- Parámetros SIN prefijo a propósito: el portal y la app la llaman con nombres
-- (pantalla, accion, mensaje, detalle). Cambiarlos rompe esas llamadas sin error visible.
CREATE FUNCTION public.registrar_error(pantalla text, accion text, mensaje text, detalle jsonb DEFAULT '{}'::jsonb)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT public._errores_anotar('pantalla', (SELECT public.auth_employee_id()),
                                (SELECT public.auth_employee_branch_id()),
                                registrar_error.pantalla, registrar_error.accion,
                                registrar_error.mensaje, registrar_error.detalle)
$$;

-- Desde una edge function (service_role): la función dice quién era, si lo sabe.
CREATE FUNCTION public.registrar_error_servidor(p_funcion text, p_accion text, p_mensaje text,
  p_detalle jsonb DEFAULT '{}'::jsonb, p_employee uuid DEFAULT NULL, p_branch bigint DEFAULT NULL)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT public._errores_anotar('funcion', p_employee, p_branch, p_funcion, p_accion, p_mensaje, p_detalle)
$$;

REVOKE EXECUTE ON FUNCTION public.error_huella(text, text, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.errores_avisar(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.errores_avisar_pendientes() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._errores_anotar(text, uuid, bigint, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.registrar_error(text, text, text, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.registrar_error_servidor(text, text, text, jsonb, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.error_huella(text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.errores_avisar(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.errores_avisar_pendientes() TO service_role;
GRANT EXECUTE ON FUNCTION public._errores_anotar(text, uuid, bigint, text, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.registrar_error(text, text, text, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.registrar_error_servidor(text, text, text, jsonb, uuid, bigint) TO service_role;

-- ── 5 · Sin cron nuevo ──────────────────────────────────────────────────────
-- (a) El repaso de pendientes NO va en tick-minuto (Revisión: ese tick sólo
-- encola HTTP). Nace como fila APAGADA en cron.job y la recoge tick-minuto-sql
-- (migración de memoria (4)). Hasta entonces los avisos salen en línea, y lo
-- que quede contado sale con la próxima falla de esa huella.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'errores-avisar-pendientes') THEN
    PERFORM cron.schedule('errores-avisar-pendientes', '*/5 * * * *', 'SELECT public.errores_avisar_pendientes()');
  END IF;
  PERFORM cron.alter_job(jobid, active := false) FROM cron.job WHERE jobname = 'errores-avisar-pendientes';
END $$;
-- (b) Retención 90 días: una línea más en purge-sync-logs-daily (guarda «sólo si existe»).
DO $$
DECLARE v_id bigint; v_cmd text;
BEGIN
  SELECT jobid, command INTO v_id, v_cmd FROM cron.job WHERE jobname = 'purge-sync-logs-daily';
  IF v_id IS NULL THEN RAISE NOTICE 'sin purge-sync-logs-daily: se salta'; RETURN; END IF;
  IF position('errores_portal' IN v_cmd) = 0 THEN
    PERFORM cron.alter_job(v_id, command := v_cmd ||
      E'\n  DELETE FROM public.errores_portal WHERE created_at < now() - interval ''90 days'';' ||
      E'\n  DELETE FROM public.errores_avisos WHERE coalesce(ultimo_aviso_at, created_at) < now() - interval ''90 days'' AND pendientes = 0;\n');
  END IF;
END $$;