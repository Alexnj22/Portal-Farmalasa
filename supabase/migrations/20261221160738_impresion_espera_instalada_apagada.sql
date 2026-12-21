SET lock_timeout = '5s';

-- Impresión sin sondeo, parte de la base (diseño v2, APTO de Revisión con sus
-- cambios). La caja espera en `esperar-impresion` (edge function, ~50 s) y esa
-- función pregunta acá. Nada de esto cambia el reclamo ni el acuse: el ticket
-- se sigue sacando con `reclamar_impresion`.

-- 1) UNA sola regla de «se puede reclamar», para el reclamo y para «hay algo».
--    `LANGUAGE sql` sin `SET`: se inlinea en quien la llama (sigue usando el
--    índice de la cola).
CREATE OR REPLACE FUNCTION public.impresion_reclamable(p_estado text, p_intentos integer, p_creado timestamptz)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  SELECT p_estado = 'PENDIENTE' AND p_intentos < 3 AND p_creado >= now() - interval '10 minutes';
$function$;

REVOKE EXECUTE ON FUNCTION public.impresion_reclamable(text, integer, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.impresion_reclamable(text, integer, timestamptz) TO authenticated, service_role;

-- 2) El reclamo usa esa regla (mismo cuerpo que 20261221154446, sólo cambia el filtro).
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

    UPDATE public.impresion_dispositivos d
       SET ultimo_latido  = now(),
           agente_version = coalesce(p_version, d.agente_version),
           agente_canal   = coalesce(p_canal,   d.agente_canal)
     WHERE d.id = p_device
       AND (d.ultimo_latido IS NULL
            OR d.ultimo_latido < now() - interval '30 seconds'
            OR (p_version IS NOT NULL AND p_version IS DISTINCT FROM d.agente_version)
            OR (p_canal   IS NOT NULL AND p_canal   IS DISTINCT FROM d.agente_canal));

    RETURN QUERY
    UPDATE public.cola_impresion c
       SET estado = 'IMPRIMIENDO', reclamado_at = now(),
           intentos = c.intentos + 1, dispositivo = p_device
     WHERE c.id = (
        SELECT x.id FROM public.cola_impresion x
         WHERE x.branch_id = v_sala
           AND public.impresion_reclamable(x.estado, x.intentos, x.created_at)
         ORDER BY x.id
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
    RETURNING c.id, c.titulo, encode(c.contenido, 'base64'), v_impresora;
END;
$function$;

-- 3) Lo que pregunta `esperar-impresion`, en UNA llamada: valida la caja, late
--    (la misma escritura con freno de 30 s que el reclamo: una caja que espera
--    no deja de latir) y dice si hay algo reclamable. Caja desconocida y token
--    malo dan el MISMO error: no se distingue cuál de los dos falló.
CREATE OR REPLACE FUNCTION public.impresion_esperar_estado(p_device uuid, p_token uuid, p_version text, p_canal text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_sala bigint;
BEGIN
    SELECT d.branch_id INTO v_sala
      FROM public.impresion_dispositivos d
     WHERE d.id = p_device
       AND public.impresion_token_ok(d.token_hash, p_token)
       AND d.activo;
    IF v_sala IS NULL THEN RAISE EXCEPTION 'Caja no reconocida.'; END IF;

    UPDATE public.impresion_dispositivos d
       SET ultimo_latido  = now(),
           agente_version = coalesce(p_version, d.agente_version),
           agente_canal   = coalesce(p_canal,   d.agente_canal)
     WHERE d.id = p_device
       AND (d.ultimo_latido IS NULL
            OR d.ultimo_latido < now() - interval '30 seconds'
            OR (p_version IS NOT NULL AND p_version IS DISTINCT FROM d.agente_version)
            OR (p_canal   IS NOT NULL AND p_canal   IS DISTINCT FROM d.agente_canal));

    RETURN json_build_object(
        'branch_id', v_sala,
        'modo', CASE WHEN public.sec_exige('impresion_espera') THEN 'espera' ELSE 'sondeo' END,
        'hay', EXISTS (SELECT 1 FROM public.cola_impresion x
                        WHERE x.branch_id = v_sala
                          AND public.impresion_reclamable(x.estado, x.intentos, x.created_at)));
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.impresion_esperar_estado(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.impresion_esperar_estado(uuid, uuid, text, text) TO service_role;

-- 4) El aviso: cada vez que algo queda PENDIENTE (nuevo, o devuelto a la cola
--    por el cron), se avisa al canal privado de la sucursal. Sólo el número de
--    sucursal: el ticket nunca viaja por acá. Si Realtime falla, la impresión
--    NO falla: se anota y la caja lo ve igual en su próxima vuelta.
CREATE OR REPLACE FUNCTION public.avisar_impresion_pendiente()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
    BEGIN
        PERFORM realtime.send(jsonb_build_object('branch_id', NEW.branch_id), 'hay',
                              'impresion:' || NEW.branch_id, true);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING '[avisar_impresion_pendiente] %', SQLERRM;
    END;
    RETURN NULL;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.avisar_impresion_pendiente() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_avisar_impresion_pendiente ON public.cola_impresion;
CREATE TRIGGER trg_avisar_impresion_pendiente
  AFTER INSERT OR UPDATE OF estado ON public.cola_impresion
  FOR EACH ROW WHEN (NEW.estado = 'PENDIENTE')
  EXECUTE FUNCTION public.avisar_impresion_pendiente();

-- 5) El interruptor. Nace en `observar` = apagado: la función contesta «sondeo»
--    y el agente sigue con el escalonado. Encender = UPDATE a 'exigir'.
INSERT INTO public.security_config (key, estado, nota)
VALUES ('impresion_espera', 'observar',
        'Impresión sin sondeo (2026-12-21). exigir = la caja espera el aviso; observar = sigue preguntando escalonado. Marcha atrás: volver a observar.')
ON CONFLICT (key) DO NOTHING;
