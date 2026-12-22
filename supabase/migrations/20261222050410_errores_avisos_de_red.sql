-- Avisos de fallas: la red sólo si se repite, y en español claro.
--
-- Un tropiezo de internet de una sucursal mandó dos avisos, en inglés. Todas las
-- fallas se siguen anotando igual en `errores_portal`; cambia cuándo y cómo se
-- avisa:
--   · red: un aviso por sucursal, con 5 o más cortes en 10 minutos;
--   · red en 3 o más sucursales a la vez, o en 2 con 2 o más cortes cada una:
--     UN aviso, el portal no responde;
--   · una acción que no contesta, con el mismo mínimo: es la acción la que
--     falla, no la red, y se avisa como cualquier falla;
--   · una pantalla que no cargó: se avisa si le pasa a 2 personas;
--   · «No se pudo ingresar.» a segundos de un corte de la misma persona en la
--     misma pantalla: es el mismo corte. Se anota como acompañante, sin aviso;
--   · el texto original queda en el detalle, nunca en el aviso.
--
-- En una caída esto corre una vez por error, con la base ya apretada: primero se
-- mira si el aviso ya salió, el cálculo es UNA consulta con tope de filas, sólo
-- uno calcula a la vez, y nadie espera una fila ocupada. Si el cálculo falla o
-- se corta, el error igual queda anotado.
SET lock_timeout = '5s';

-- Estas tres van sin `SET search_path` a propósito: sólo comparan texto, y así
-- la base las integra en la consulta en vez de llamarlas miles de veces.
-- Y con LIKE, no con expresiones: son los textos exactos de los navegadores y
-- cuesta menos de la mitad.
-- La versión de Chrome dice «Failed to fetch dynamically imported module»: es
-- una pantalla que no cargó, no un corte cualquiera.
CREATE FUNCTION public.error_es_de_pantalla(p_mensaje text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT coalesce(p_mensaje, '') LIKE ANY (ARRAY['%dynamically imported module%', '%Importing a module script failed%'])
$function$;

CREATE FUNCTION public.error_es_de_accion(p_mensaje text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT coalesce(p_mensaje, '') LIKE '%Failed to send a request to the Edge Function%'
$function$;

CREATE FUNCTION public.error_es_de_red(p_mensaje text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT NOT public.error_es_de_pantalla(p_mensaje)
     AND (public.error_es_de_accion(p_mensaje)
          OR coalesce(p_mensaje, '') LIKE ANY (ARRAY['%NetworkError%', '%Failed to fetch%', '%Load failed%']))
$function$;

-- Un mensaje que no dice qué pasó: «No se pudo ingresar.». Con una causa detrás
-- («No se pudo guardar: falta el lote») ya no es genérico.
CREATE FUNCTION public.error_es_generico(p_mensaje text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(p_mensaje, '') ~* ('^(No se pud(o|ieron)( [^:.,;]{1,40})?|Algo (falló|salió mal)|Error( inesperado)?)[.]?'
    || '( (Intenta|Intenta de|Vuelve a intentar|Prueba)[^:.]{0,25}[.]?)?$')
$function$;

-- Qué está fallando de red en los últimos 10 minutos, en una sola consulta:
--   cortes  {sucursal: cuántos}. Cada persona cuenta una vez por minuto: al abrir
--           una pantalla fallan varias consultas a la vez y eso es UN corte; una
--           fila que se repite sin parar cuenta cada minuto que duró. Los minutos
--           van como bits (0 a 10) para no abrir una fila por minuto;
--   caidas  las acciones que no contestan en varias sucursales. No son cortes;
--   varias  en cuántas sucursales falla el portal, o 0 si no alcanza.
-- «Varias» es 3 sucursales, o 2 con 2 o más cada una: dos tropiezos sueltos no
-- son el portal (Salud 3 a las 15:39 y Salud 1 a las 15:44 del 2026-12-21).
-- Mira sólo las 5,000 fallas más nuevas: en una caída sobran para decidir.
-- jsonb-agg: a lo sumo un puñado de sucursales y de acciones, no un listado.
CREATE FUNCTION public.errores_red_ahora()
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
    SELECT y.branch_id, sum(y.n)::int AS n
      FROM (SELECT branch_id, employee_id, bit_count(bit_or(minutos)::bit(11)) AS n
              FROM p WHERE NOT (accion AND huella IN (SELECT huella FROM caidas)) GROUP BY 1, 2) y
     GROUP BY 1)
  SELECT jsonb_build_object(
    'cortes', (SELECT coalesce(jsonb_object_agg(coalesce(branch_id::text, 'sin'), n), '{}'::jsonb) FROM cortes),
    'caidas', (SELECT coalesce(jsonb_agg(huella), '[]'::jsonb) FROM caidas),
    'varias', (SELECT CASE WHEN count(*) >= 3 OR count(*) FILTER (WHERE n >= 2) >= 2 THEN count(*) ELSE 0 END
                 FROM cortes WHERE branch_id IS NOT NULL))
$function$;

-- Lo que dice el aviso. Un mensaje que el portal ya escribe en español pasa tal
-- cual; lo demás se dice en una frase. Si la causa después de los dos puntos es
-- técnica («No se pudo guardar: duplicate key…»), queda sólo la primera parte.
CREATE FUNCTION public.error_en_claro(p_mensaje text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE
    WHEN p_mensaje ~* 'FORBIDDEN|PERMISSION_DENIED|permission denied|row-level security|not authorized'
      THEN 'Alguien abrió algo que su permiso no le deja ver.'
    WHEN p_mensaje ~* 'timeout|timed out|connection pool' THEN 'El portal tardó demasiado en responder.'
    WHEN public.error_es_de_pantalla(p_mensaje) THEN 'Una pantalla no cargó. Hay que recargar.'
    WHEN public.error_es_de_accion(p_mensaje) THEN 'Una acción no responde en varias sucursales.'
    WHEN p_mensaje ~ '^[^:]{3,120}:\s'
         AND split_part(p_mensaje, ':', 1) ~* '\m(el|la|los|las|un|una|que|ya|no|se|está|falta)\M'
         AND (c.causa ~ '[{}]|[[:alnum:]]_[[:alnum:]]|PGRST|^\s*([0-9]{3,5}|E[A-Z]{4,})\s*$'
              OR (c.causa ~ '[a-z]' AND c.causa !~* '\m(el|la|los|las|un|una|que|ya|esa|ese|esta|está|falta|hay|del|en|con|por|sin|sólo|solo)\M'))
      THEN rtrim(split_part(p_mensaje, ':', 1), ' .') || '.'
    WHEN p_mensaje ~* 'non-2xx' THEN 'Una acción no se pudo completar.'
    WHEN p_mensaje ~* '\m(TypeError|ReferenceError|RangeError|SyntaxError|undefined|is not a function|null)\M'
      THEN 'La pantalla tuvo un error.'
    WHEN p_mensaje ~* '\m(el|la|los|las|una|que|ya|esa|ese|esta|está|se pudo|falta|hay|no se)\M'
      THEN rtrim(left(replace(replace(replace(replace(p_mensaje, 'APPROVED', 'aprobada'), 'REJECTED', 'rechazada'),
                                 'PENDING', 'pendiente'), 'CANCELLED', 'cancelada'), 180), ' .') || '.'
    ELSE 'Algo falló en esta pantalla.' END
    FROM (SELECT substr(p_mensaje, strpos(p_mensaje, ':') + 1) AS causa) c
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
  v_clave text;
  v_marca jsonb := '{}'::jsonb;
  v_ahora jsonb;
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

  IF v_det ? 'acompana_a_un_corte' THEN RETURN true; END IF;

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

-- `p_red` es lo que ya calculó `_errores_anotar`; sin él, se calcula aquí.
CREATE FUNCTION public.errores_avisar_con(p_huella text, p_red jsonb)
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
      ELSE (SELECT count(DISTINCT e.employee_id) FROM (
              SELECT n.employee_id, n.mensaje, n.ultimo_at FROM public.errores_portal n
               WHERE n.created_at > now() - interval '1 day' ORDER BY n.created_at DESC LIMIT 5000) e
             WHERE e.ultimo_at > now() - interval '10 minutes' AND public.error_es_de_pantalla(e.mensaje)) END;
    IF v_n < (CASE v_tipo WHEN 'red' THEN 5 ELSE 2 END)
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

CREATE OR REPLACE FUNCTION public.errores_avisar(p_huella text)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT public.errores_avisar_con(p_huella, NULL)
$function$;

-- Lo que quedó pendiente con la regla vieja no se manda.
UPDATE public.errores_avisos SET pendientes = 0
 WHERE pendientes > 0 AND public.error_es_de_red(ejemplo->>'mensaje');

REVOKE EXECUTE ON FUNCTION public.error_es_de_pantalla(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.error_es_de_accion(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.error_es_de_red(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.error_es_generico(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.errores_avisar_con(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.errores_red_ahora() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.error_en_claro(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.error_es_de_pantalla(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.error_es_de_accion(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.error_es_de_red(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.error_es_generico(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.errores_avisar_con(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.errores_red_ahora() TO service_role;
GRANT EXECUTE ON FUNCTION public.error_en_claro(text) TO service_role;
