-- Avisos de fallas: sin falsas alarmas.
--
-- Todo se sigue anotando en `errores_portal`; cambia cuándo se avisa.
--   · «El portal no responde en N sucursales» exige 2 o más sucursales con fallas
--     en 2 o más minutos distintos cada una. Antes bastaba una suelta en tres.
--   · Una lectura cancelada por el navegador cuenta como corte de red, no como
--     falla de la pantalla. También la sesión que espera a otra pestaña.
--   · «No se pudieron leer…» suelta se recupera al reintentar: se avisa si se
--     repite en 10 minutos.
--   · Cuando el portal dice que no y por qué, es una regla: se anota marcada con
--     `aviso_de_regla` y no se avisa. «No tienes permiso…» sí, si les pasa a 3
--     personas en 10 minutos.
--   · Un guardado que cortó la recarga de la página se anota (`al_salir`) y no se
--     avisa. Si era una función que sólo lee, no se anota.
SET lock_timeout = '5s';

-- ¿El mensaje es una regla del portal que le dijo que no a la persona, y por qué?
-- «Ya hay una solicitud de… esperando respuesta.» no es una falla.
-- Tiene que ser una frase en español y terminada; ante cualquier señal de falla,
-- de texto técnico o de inglés, no es una regla y se avisa como siempre.
CREATE FUNCTION public.error_es_aviso_de_regla(p_mensaje text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT length(m.t) BETWEEN 12 AND 400
     AND m.t ~ '[.!?»)]$'
     AND m.t ~* '\m(el|la|los|las|un|una|que|ya|no|se|esa|ese|este|esta|está|en|hay|tu|tus|falta)\M'
     AND m.t !~* ('\mno se pud|\mno se (guard|registr|cont|avis|anot|envi|ley|encontr|complet|sabe)|\mfall|\merror|\msoporte|\msistema'
               || '|\mintenta|\mvuelve a|\mtard|\mrespond|\mconfirmó|\msin confirmar|\mconexi|\mconect|\minternet|\mservidor|\mrecarga'
               || '|\mhuérfan|\mnull\M|\mundefined\M|[[:alnum:]]_[[:alnum:]]|https?:|[{}<>]|PGRST'
               || '|quedó en\M|quedó con\M|se esperaba|no cuadra|no coincid|\mno lleg|llegó cambiad|\mno entr|no está configurad|\mtoken|\msecreto|\mkardex'
               || '|\m(the|not|is|could|failed|invalid|missing|returned|request|denied|required)\M')
     AND m.t !~ '^[A-Z][A-Z0-9_ ]*[.]?$'
    FROM (SELECT btrim(regexp_replace(coalesce(p_mensaje, ''), ' · [0-9A-Z]{5}$', '')) AS t) m
$function$;
REVOKE EXECUTE ON FUNCTION public.error_es_aviso_de_regla(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.error_es_aviso_de_regla(text) TO service_role;

CREATE OR REPLACE FUNCTION public.error_es_de_red(p_mensaje text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT NOT public.error_es_de_pantalla(p_mensaje)
     AND (public.error_es_de_accion(p_mensaje)
          OR coalesce(p_mensaje, '') LIKE ANY (ARRAY['%NetworkError%', '%Failed to fetch%', '%Load failed%', '%Network request failed%', '%AbortError%', '%LockManager lock%']))
$function$;

-- jsonb-agg: a lo sumo un puñado de sucursales y de acciones, no un listado.
CREATE OR REPLACE FUNCTION public.errores_red_ahora()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH nuevas AS (
    SELECT e.huella, e.branch_id, e.employee_id, e.mensaje, e.created_at, e.ultimo_at
      FROM public.errores_portal e
     WHERE e.created_at > now() - interval '1 day'
     ORDER BY e.created_at DESC LIMIT 5000),
  e AS (
    SELECT n.huella, n.branch_id, n.employee_id, public.error_es_de_accion(n.mensaje) AS accion,
           greatest(0, floor(extract(epoch FROM date_trunc('minute', n.created_at) - v.desde) / 60))::int AS lo,
           least(10, floor(extract(epoch FROM date_trunc('minute', n.ultimo_at) - v.desde) / 60))::int AS hi
      FROM nuevas n CROSS JOIN (SELECT date_trunc('minute', now() - interval '10 minutes') AS desde) v
     WHERE n.ultimo_at > now() - interval '10 minutes' AND public.error_es_de_red(n.mensaje)),
  p AS (
    SELECT huella, accion, branch_id, employee_id, bit_or((1 << (hi + 1)) - (1 << lo)) AS minutos
      FROM e GROUP BY 1, 2, 3, 4),
  caidas AS (
    SELECT x.huella
      FROM (SELECT huella, branch_id, sum(bit_count(minutos::bit(11))) AS n
              FROM p WHERE accion AND branch_id IS NOT NULL GROUP BY 1, 2) x
     GROUP BY x.huella
    HAVING count(*) >= 3 OR count(*) FILTER (WHERE x.n >= 2) >= 2),
  cortes AS (
    SELECT y.branch_id, sum(bit_count(y.minutos::bit(11)))::int AS n, bit_count(bit_or(y.minutos)::bit(11)) AS distintos
      FROM (SELECT branch_id, employee_id, bit_or(minutos) AS minutos
              FROM p WHERE NOT (accion AND huella IN (SELECT huella FROM caidas)) GROUP BY 1, 2) y
     GROUP BY 1)
  SELECT jsonb_build_object(
    'cortes', (SELECT coalesce(jsonb_object_agg(coalesce(branch_id::text, 'sin'), n), '{}'::jsonb) FROM cortes),
    'caidas', (SELECT coalesce(jsonb_agg(huella), '[]'::jsonb) FROM caidas),
    'varias', (SELECT CASE WHEN count(*) >= 2 THEN count(*) ELSE 0 END
                 FROM cortes WHERE branch_id IS NOT NULL AND distintos >= 2))
$function$;

CREATE OR REPLACE FUNCTION public._errores_anotar(p_origen text, p_employee uuid, p_branch bigint, p_pantalla text, p_accion text, p_mensaje text, p_detalle jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_h    text := public.error_huella(p_origen, p_pantalla, p_accion, p_mensaje);
  v_det  jsonb := coalesce(p_detalle, '{}'::jsonb);
  v_id   bigint;
  v_sala text;
  v_red  boolean := public.error_es_de_red(p_mensaje);
  v_pant boolean := public.error_es_de_pantalla(p_mensaje);
  v_gen  boolean := public.error_es_generico(p_mensaje);
  v_regla boolean := p_origen = 'pantalla' AND public.error_es_aviso_de_regla(p_mensaje);
  v_permiso boolean := v_regla AND p_mensaje ~* '\mno tienes permiso|\msin permiso';
  v_clave text;
  v_marca jsonb := '{}'::jsonb;
  v_ahora jsonb;
BEGIN
  -- La pantalla no sabe si una función de la base lee o guarda; la base sí. Leer
  -- no es un guardado cortado.
  IF p_origen = 'pantalla' AND v_det ? 'rpc' AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc f WHERE f.pronamespace = 'public'::regnamespace
          AND f.proname = v_det->>'rpc' AND f.provolatile = 'v') THEN
    RETURN false;
  END IF;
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

  -- El portal dijo que no, y dijo por qué: se anota marcada, sin aviso.
  IF v_regla THEN v_det := v_det || '{"aviso_de_regla": true}'::jsonb; END IF;

  -- ¿Acompaña a un corte de esta persona, en esta pantalla, de hace segundos?
  IF v_gen AND p_employee IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.errores_portal e
        WHERE e.employee_id = p_employee AND e.pantalla IS NOT DISTINCT FROM left(p_pantalla, 120)
          AND e.created_at > now() - interval '1 day' AND e.ultimo_at > now() - interval '10 seconds'
          AND public.error_es_de_red(e.mensaje)) THEN
    v_det := v_det || '{"acompana_a_un_corte": true}'::jsonb;
  END IF;

  -- La misma falla de la misma persona en 60 s: suma, no inserta.
  UPDATE public.errores_portal SET veces = veces + 1, ultimo_at = now(),
         detalle = CASE WHEN v_det ? 'acompana_a_un_corte' THEN coalesce(detalle, '{}'::jsonb) || '{"acompana_a_un_corte": true}'::jsonb ELSE detalle END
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

  IF (v_regla AND NOT v_permiso) OR (p_origen = 'pantalla' AND v_det ? 'al_salir') OR v_det ? 'acompana_a_un_corte' THEN RETURN true; END IF;

  -- De aquí en adelante es el aviso, en su propio bloque: si falla o la base lo
  -- corta por lento, lo de arriba ya quedó anotado.
  BEGIN
    -- Y al revés: la genérica llegó primero. Si ya se avisó, sólo queda marcada.
    IF v_red AND p_employee IS NOT NULL THEN
      WITH g AS (
        UPDATE public.errores_portal e
           SET detalle = coalesce(e.detalle, '{}'::jsonb) || '{"acompana_a_un_corte": true}'::jsonb
         WHERE e.employee_id = p_employee AND e.pantalla IS NOT DISTINCT FROM left(p_pantalla, 120)
           AND e.created_at > now() - interval '1 day' AND e.ultimo_at > now() - interval '10 seconds'
           AND public.error_es_generico(e.mensaje) AND NOT coalesce(e.detalle, '{}'::jsonb) ? 'acompana_a_un_corte'
        RETURNING e.huella),
      libres AS (SELECT a.huella FROM public.errores_avisos a WHERE a.huella IN (SELECT g.huella FROM g) FOR UPDATE SKIP LOCKED)
      UPDATE public.errores_avisos SET pendientes = greatest(pendientes - 1, 0)
       WHERE huella IN (SELECT huella FROM libres);
    END IF;

    -- Un corte se avisa por sucursal, no por pantalla ni por texto; en varias a
    -- la vez, una sola vez para todas.
    v_clave := CASE WHEN v_red THEN 'red:' || coalesce(p_branch::text, 'sin')
                    WHEN v_pant THEN 'pantalla-no-carga' ELSE v_h END;

    -- ¿Ya salió ese aviso hace menos de 15 minutos? Se suma y listo. La fila
    -- ocupada por otro no se espera: la cuenta exacta está en errores_portal.
    IF EXISTS (SELECT 1 FROM public.errores_avisos
                WHERE (huella = v_clave OR (v_red AND huella IN ('red:varias', v_h)))
                  AND ultimo_aviso_at > now() - interval '15 minutes') THEN
      UPDATE public.errores_avisos SET pendientes = pendientes + 1
       WHERE huella = (SELECT huella FROM public.errores_avisos
                        WHERE (huella = v_clave OR (v_red AND huella IN ('red:varias', v_h)))
                          AND ultimo_aviso_at > now() - interval '15 minutes'
                        ORDER BY huella = 'red:varias' DESC LIMIT 1 FOR UPDATE SKIP LOCKED);
      RETURN true;
    END IF;

    -- Uno solo decide a la vez. El que encuentra a otro decidiendo no espera.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('errores-aviso:' || CASE WHEN v_red THEN 'red' ELSE v_clave END, 0)) THEN
      RETURN true;
    END IF;

    IF v_red THEN
      v_ahora := public.errores_red_ahora();
      IF (v_ahora->>'varias')::int >= 2 THEN
        v_clave := 'red:varias'; v_marca := '{"tipo": "varias"}'::jsonb;
      ELSIF v_ahora->'caidas' ? v_h THEN
        v_clave := v_h;
      ELSE
        v_marca := jsonb_build_object('tipo', 'red', 'branch_id', p_branch);
      END IF;
    ELSIF v_pant THEN
      v_marca := '{"tipo": "pantalla"}'::jsonb;
    ELSIF v_permiso THEN
      -- A una persona es la regla; a varias a la vez, un permiso mal quitado.
      v_marca := '{"tipo": "permiso"}'::jsonb;
    ELSIF v_gen AND p_mensaje ~* '^No se pud(o|ieron) (leer|cargar)' THEN
      -- Una lectura suelta se recupera sola al reintentar.
      v_marca := '{"tipo": "lectura"}'::jsonb;
    END IF;
    SELECT name INTO v_sala FROM public.branches WHERE id = p_branch;
    INSERT INTO public.errores_avisos (huella, pendientes, ejemplo)
    VALUES (v_clave, 1, jsonb_build_object('pantalla', p_pantalla, 'mensaje', left(p_mensaje, 300), 'sucursal', v_sala) || v_marca)
    ON CONFLICT (huella) DO UPDATE SET pendientes = errores_avisos.pendientes + 1, ejemplo = EXCLUDED.ejemplo;
    PERFORM public.errores_avisar_con(v_clave, v_ahora);
  -- `query_canceled` se nombra: OTHERS no lo incluye, y es el corte por lento.
  EXCEPTION WHEN query_canceled OR OTHERS THEN
    RAISE WARNING 'errores_portal: anotado, sin aviso: %', SQLERRM;
  END;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  -- Anotar una falla nunca puede ser otra falla para quien la sufrió.
  RAISE WARNING 'errores_portal: no se anotó: %', SQLERRM;
  RETURN false;
END $function$;

CREATE OR REPLACE FUNCTION public.errores_avisar_con(p_huella text, p_red jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  a      public.errores_avisos;
  v_dest uuid[];
  v_tit  text;
  v_cue  text;
  v_n    integer;
  v_tipo text;
  v_red  jsonb := p_red;
BEGIN
  SELECT * INTO a FROM public.errores_avisos WHERE huella = p_huella FOR UPDATE;
  IF NOT FOUND OR a.pendientes = 0
     OR (a.ultimo_aviso_at IS NOT NULL AND a.ultimo_aviso_at > now() - interval '15 minutes') THEN
    RETURN false;
  END IF;
  -- Un tropiezo queda anotado y nada más: cada tipo tiene su mínimo.
  v_tipo := a.ejemplo->>'tipo';
  IF v_tipo IS NOT NULL THEN
    v_red := coalesce(v_red, public.errores_red_ahora());
    v_n := CASE v_tipo
      WHEN 'varias' THEN (v_red->>'varias')::int
      WHEN 'red' THEN coalesce((v_red->'cortes'->>coalesce(a.ejemplo->>'branch_id', 'sin'))::int, 0)
      WHEN 'lectura' THEN (SELECT coalesce(sum(l.veces), 0)::int FROM public.errores_portal l
                            WHERE l.huella = p_huella AND l.created_at > now() - interval '1 day'
                              AND l.ultimo_at > now() - interval '10 minutes'
                              AND NOT coalesce(l.detalle, '{}'::jsonb) ? 'acompana_a_un_corte')
      WHEN 'permiso' THEN (SELECT count(DISTINCT l.employee_id)::int FROM public.errores_portal l
                            WHERE l.huella = p_huella AND l.created_at > now() - interval '1 day'
                              AND l.ultimo_at > now() - interval '10 minutes')
      ELSE (SELECT count(DISTINCT e.employee_id) FROM (
              SELECT n.employee_id, n.mensaje, n.ultimo_at FROM public.errores_portal n
               WHERE n.created_at > now() - interval '1 day' ORDER BY n.created_at DESC LIMIT 5000) e
             WHERE e.ultimo_at > now() - interval '10 minutes' AND public.error_es_de_pantalla(e.mensaje)) END;
    IF v_n < (CASE v_tipo WHEN 'red' THEN 5 WHEN 'permiso' THEN 3 ELSE 2 END)
       -- Lo que ya explica el aviso de varias sucursales no se repite aparte.
       OR (v_tipo <> 'varias' AND ((v_red->>'varias')::int >= 2
           OR EXISTS (SELECT 1 FROM public.errores_avisos v
                       WHERE v.huella = 'red:varias' AND v.ultimo_aviso_at > now() - interval '15 minutes'))) THEN
      UPDATE public.errores_avisos SET pendientes = 0 WHERE huella = p_huella;
      RETURN false;
    END IF;
  END IF;
  SELECT array_agg(employee_id) INTO v_dest FROM public.errores_destinatarios;
  UPDATE public.errores_avisos SET ultimo_aviso_at = now(), pendientes = 0 WHERE huella = p_huella;
  IF v_dest IS NULL THEN RETURN false; END IF;

  IF v_tipo = 'varias' THEN
    v_tit := 'El portal no responde en ' || v_n || ' sucursales';
    v_cue := 'Pasó en los últimos 10 minutos.';
  ELSIF v_tipo = 'red' THEN
    v_tit := coalesce(a.ejemplo->>'sucursal', 'El portal') || ' tuvo cortes de internet';
    v_cue := 'Falló ' || v_n || ' veces en 10 minutos.';
  ELSIF v_tipo = 'pantalla' THEN
    v_tit := 'Una pantalla no cargó';
    v_cue := 'Hay que recargar. Le pasó a ' || v_n || ' personas en 10 minutos.';
  ELSIF v_tipo = 'permiso' THEN
    v_tit := 'Varias personas sin permiso';
    v_cue := 'A ' || v_n || ' personas les salió en 10 minutos: «' || (a.ejemplo->>'mensaje') || '»';
  ELSE
    v_tit := 'Falla en ' || CASE WHEN a.ejemplo->>'pantalla' LIKE '/_%'
               THEN initcap(replace(split_part(ltrim(a.ejemplo->>'pantalla', '/'), '/', 1), '-', ' '))
               ELSE 'el portal' END;
    v_cue := public.error_en_claro(a.ejemplo->>'mensaje')
          || CASE WHEN a.pendientes > 1 THEN ' Pasó ' || a.pendientes || ' veces.' ELSE '' END
          || coalesce(' ' || (a.ejemplo->>'sucursal') || '.', '');
  END IF;
  INSERT INTO public.notifications (recipient_id, type, title, body, link, metadata)
  SELECT d, 'ERROR_PORTAL', v_tit, v_cue, '/auditoria-del-sistema',
         jsonb_build_object('huella', p_huella, 'veces', a.pendientes, 'pantalla', a.ejemplo->>'pantalla',
                            'texto_original', a.ejemplo->>'mensaje')
    FROM unnest(v_dest) d;
  PERFORM net.http_post(
    url := public.push_function_url(), headers := public.push_function_headers(),
    body := jsonb_build_object('title', v_tit, 'message', v_cue, 'url', '/auditoria-del-sistema',
                               'urgent', false, 'target_type', 'EMPLOYEE', 'target_value', to_jsonb(v_dest)));
  RETURN true;
END $function$;
