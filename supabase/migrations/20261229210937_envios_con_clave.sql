SET lock_timeout = '5s';

-- Un envío que llega dos veces se hace una sola vez: la segunda recibe lo que
-- contestó la primera. La clave la crea la pantalla al tocar el botón.
CREATE TABLE public.envios_con_clave (
  clave        text PRIMARY KEY CHECK (length(clave) BETWEEN 8 AND 100),
  operacion    text NOT NULL,
  employee_id  uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  codigo_http  integer,
  respuesta    jsonb,
  terminado_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX envios_con_clave_employee_idx ON public.envios_con_clave (employee_id);
CREATE INDEX envios_con_clave_created_idx ON public.envios_con_clave (created_at);
ALTER TABLE public.envios_con_clave ENABLE ROW LEVEL SECURITY;
-- Sólo la usa el servidor: nadie la lee ni la escribe desde una pantalla.
CREATE POLICY bloqueo_global ON public.envios_con_clave AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY envios_con_clave_nadie ON public.envios_con_clave FOR SELECT TO authenticated USING (false);
REVOKE ALL ON public.envios_con_clave FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.envios_con_clave TO service_role;

-- `{nuevo: true}` sólo a uno: lo decide la clave primaria. A los demás, en qué va.
CREATE FUNCTION public.envio_tomar(p_clave text, p_operacion text, p_empleado uuid) RETURNS json
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE e public.envios_con_clave;
BEGIN
  -- Se guardan 30 días; se limpia de a poco, sin otro cron.
  DELETE FROM public.envios_con_clave WHERE clave IN (
    SELECT x.clave FROM public.envios_con_clave x WHERE x.created_at < now() - interval '30 days' LIMIT 20 FOR UPDATE SKIP LOCKED);
  INSERT INTO public.envios_con_clave (clave, operacion, employee_id) VALUES (p_clave, p_operacion, p_empleado)
  ON CONFLICT (clave) DO NOTHING;
  IF FOUND THEN RETURN json_build_object('nuevo', true); END IF;
  SELECT * INTO e FROM public.envios_con_clave WHERE clave = p_clave;
  IF e.operacion IS DISTINCT FROM p_operacion OR e.employee_id IS DISTINCT FROM p_empleado THEN
    RAISE EXCEPTION 'Esa clave es de otro envío.';
  END IF;
  RETURN json_build_object('nuevo', false, 'listo', e.terminado_at IS NOT NULL, 'codigo_http', e.codigo_http, 'respuesta', e.respuesta,
                           'segundos', floor(extract(epoch FROM now() - e.created_at))::int);
END $f$;

CREATE FUNCTION public.envio_terminar(p_clave text, p_codigo integer, p_respuesta jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, extensions AS $f$
  UPDATE public.envios_con_clave SET codigo_http = p_codigo, respuesta = p_respuesta, terminado_at = now()
   WHERE clave = p_clave AND terminado_at IS NULL;
$f$;
REVOKE EXECUTE ON FUNCTION public.envio_tomar(text, text, uuid), public.envio_terminar(text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.envio_tomar(text, text, uuid), public.envio_terminar(text, integer, jsonb) TO service_role;
