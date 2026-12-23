-- Guardar el enlace de pago avisa cuando no guardó nada (el pago no existe o
-- ya no está en «creado»). Antes devolvía éxito y el enlace quedaba suelto.
-- Misma firma: CREATE OR REPLACE conserva los permisos (sólo service_role).
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.apartado_enlace_guardar(p_identificador text, p_enlace_id bigint, p_url text, p_prueba boolean, p_codigo text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  UPDATE public.app_reservas_pagos
     SET enlace_id = p_enlace_id, enlace_url = p_url, enlace_prueba = p_prueba,
         enlace_codigo = COALESCE(p_codigo, enlace_codigo)
   WHERE identificador = p_identificador AND estado = 'creado';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se guardó el enlace: el pago no existe o ya no está esperando.'
      USING ERRCODE = 'P0002';
  END IF;
END;
$function$;
