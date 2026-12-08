-- El push de un aviso llevaba '/my-announcements' (la ruta vieja en inglés).
-- La app del personal no la conoce y abría el portal web adentro, que en el
-- teléfono pide descargar la app: el aviso no se veía. Ahora '/mis-avisos',
-- que la app traduce a su pantalla nativa de Comunicados.
-- Partido de la definición VIVA (2026-12-08); sólo cambia la url.
SET lock_timeout = '5s';
CREATE OR REPLACE FUNCTION public.enviar_push_de_aviso(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    a     public.announcements;
    v_ids uuid[];
BEGIN
    SELECT * INTO a FROM public.announcements WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR a.is_archived OR a.push_enviado_at IS NOT NULL
       OR (a.scheduled_for IS NOT NULL AND a.scheduled_for > now()) THEN
        RETURN false;
    END IF;

    -- Se marca aunque no haya a quién: así el cron no lo vuelve a mirar.
    UPDATE public.announcements SET push_enviado_at = now() WHERE id = p_id;

    v_ids := public.audiencia_de_aviso(a.target_type, a.target_value);
    IF v_ids IS NOT NULL AND coalesce(array_length(v_ids, 1), 0) = 0 THEN
        RETURN false;
    END IF;

    PERFORM net.http_post(
        url     := public.push_function_url(),
        headers := public.push_function_headers(),
        body    := jsonb_build_object(
            'announcement_id', a.id,
            'title',   COALESCE(a.title, 'Nuevo aviso'),
            'message', CASE WHEN a.priority = 'URGENT' THEN 'Aviso urgente · Portal Farmalasa' ELSE 'Nuevo aviso · Portal Farmalasa' END,
            'url',     '/mis-avisos',
            'urgent',  (a.priority = 'URGENT'),
            'target_type',  CASE WHEN v_ids IS NULL THEN 'GLOBAL' ELSE 'EMPLOYEE' END,
            'target_value', CASE WHEN v_ids IS NULL THEN NULL ELSE to_jsonb(v_ids) END));
    RETURN true;
END;
$function$;
