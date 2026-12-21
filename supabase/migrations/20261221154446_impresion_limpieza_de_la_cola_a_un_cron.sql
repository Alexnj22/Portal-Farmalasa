SET lock_timeout = '5s';

-- La limpieza de la cola sale de cada pregunta de la caja y pasa a un cron de
-- un minuto (2026-12-21, pedido del usuario: bajar las llamadas de las cajas).
-- Con el agente preguntando cada 2 a 15 s, tres UPDATE por pregunta eran la
-- mayor parte del trabajo de `reclamar_impresion` sin que hubiera nada que
-- imprimir. Lo que hacían se conserva así:
--   * IMPRIMIENDO de más de 2 min vuelve a la cola → el cron, cada minuto.
--   * PENDIENTE con 3 intentos pasa a ERROR → el cron; y la caja ya no lo
--     reclama (`intentos < 3` en el reclamo), así no sale una cuarta vez en el
--     minuto que el cron tarda en verlo.
--   * PENDIENTE de más de 10 min se vence y se avisa → el cron; y la caja ya no
--     lo reclama (`created_at` en el reclamo), por la misma razón.
-- El latido se sigue escribiendo acá: «la caja contesta» se mira a 2 minutos y
-- el agente más lento pregunta cada 15 s (latido de 30 s → a lo sumo ~45 s).

CREATE OR REPLACE FUNCTION public.mantener_cola_impresion()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_n integer := 0; v_k integer;
BEGIN
    UPDATE public.cola_impresion c
       SET estado = 'PENDIENTE', reclamado_at = NULL
     WHERE c.estado = 'IMPRIMIENDO'
       AND c.reclamado_at < now() - interval '2 minutes';
    GET DIAGNOSTICS v_k = ROW_COUNT; v_n := v_n + v_k;

    UPDATE public.cola_impresion c
       SET estado = 'ERROR', error = coalesce(c.error, 'No se pudo imprimir despues de 3 intentos.')
     WHERE c.estado = 'PENDIENTE' AND c.intentos >= 3;
    GET DIAGNOSTICS v_k = ROW_COUNT; v_n := v_n + v_k;

    v_n := v_n + public.vencer_impresiones_atrasadas(NULL);
    RETURN v_n;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.mantener_cola_impresion() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mantener_cola_impresion() TO service_role;

CREATE OR REPLACE FUNCTION public.reclamar_impresion(p_device uuid, p_token uuid, p_version text, p_canal text)
 RETURNS TABLE(id bigint, titulo text, contenido_b64 text, impresora text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_sala bigint; v_impresora text;
BEGIN
    SELECT d.branch_id, d.impresora INTO v_sala, v_impresora
      FROM public.impresion_dispositivos d
     WHERE d.id = p_device
       AND public.impresion_token_ok(d.token_hash, p_token)
       AND d.activo;
    IF v_sala IS NULL THEN RAISE EXCEPTION 'Caja no reconocida.'; END IF;

    -- `coalesce` y no asignacion directa: la version de dos parametros llega
    -- con NULL, y no tiene por qué borrar lo que ya se sabia de esta caja.
    --
    -- El `WHERE` es lo que separa preguntar de ESCRIBIR: la fila se toca cuando
    -- el latido ya tiene 30 s, o cuando el agente dice algo distinto de lo
    -- guardado.
    UPDATE public.impresion_dispositivos d
       SET ultimo_latido  = now(),
           agente_version = coalesce(p_version, d.agente_version),
           agente_canal   = coalesce(p_canal,   d.agente_canal)
     WHERE d.id = p_device
       AND (d.ultimo_latido IS NULL
            OR d.ultimo_latido < now() - interval '30 seconds'
            OR (p_version IS NOT NULL AND p_version IS DISTINCT FROM d.agente_version)
            OR (p_canal   IS NOT NULL AND p_canal   IS DISTINCT FROM d.agente_canal));

    -- La limpieza de la cola vive en `mantener_cola_impresion` (cron de 1 min).
    -- Acá sólo se cuida de no llevarse lo que esa limpieza va a descartar.
    RETURN QUERY
    UPDATE public.cola_impresion c
       SET estado = 'IMPRIMIENDO', reclamado_at = now(),
           intentos = c.intentos + 1, dispositivo = p_device
     WHERE c.id = (
        SELECT x.id FROM public.cola_impresion x
         WHERE x.branch_id = v_sala AND x.estado = 'PENDIENTE'
           AND x.intentos < 3
           AND x.created_at >= now() - interval '10 minutes'
         ORDER BY x.id
         -- Dos agentes abiertos por error nunca se llevan la misma fila.
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
    RETURNING c.id, c.titulo, encode(c.contenido, 'base64'), v_impresora;
END;
$function$;

-- El cron de 2 minutos que sólo vencía pasa a ser el de 1 minuto que hace todo.
SELECT cron.unschedule('impresion-vencer-2min')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'impresion-vencer-2min');
SELECT cron.unschedule('impresion-mantener-1min')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'impresion-mantener-1min');
SELECT cron.schedule('impresion-mantener-1min', '* * * * *', $$SELECT public.mantener_cola_impresion()$$);
