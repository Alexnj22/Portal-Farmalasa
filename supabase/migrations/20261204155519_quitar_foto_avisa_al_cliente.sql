-- Al quitar la foto de un cliente le llega un aviso a su app. Quién la quitó
-- queda en `app_cliente_fotos.quitada_por` y nunca va en el aviso.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.cliente_foto_quitar(p_customer bigint)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_quitada boolean;
BEGIN
  IF NOT public.auth_has_module_permission('chat_clientes', 'can_edit') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  UPDATE public.app_cliente_fotos SET quitada_por = public.auth_employee_id(), quitada_at = now()
   WHERE customer_id = p_customer AND quitada_at IS NULL;
  v_quitada := FOUND;
  IF v_quitada THEN
    INSERT INTO public.app_cliente_avisos (customer_id, tipo, ref, titulo, cuerpo, enviado, url)
    VALUES (p_customer, 'perfil', 'foto:' || extract(epoch FROM clock_timestamp())::bigint,
            'Quitamos tu foto de perfil', 'No cumplía con nuestras normas. Puedes subir otra cuando quieras.', false, '/cuenta')
    ON CONFLICT (customer_id, tipo, ref) DO NOTHING;
  END IF;
  RETURN json_build_object('ok', true, 'avisado', v_quitada);
END;
$function$;
