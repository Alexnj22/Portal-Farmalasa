-- Cambiar la fecha de nacimiento desde los datos del cliente.
-- Camino propio y no `update_customer_fiscal`: un cumpleaños no es un dato fiscal,
-- no pide confirmación y no viaja a la caja. Por eso la bitácora nace con
-- `erp_synced_at` puesto: sin eso entraría en la cola de lo que falta aplicar.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.cliente_nacimiento_guardar(p_id bigint, p_fecha date)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v public.customers%ROWTYPE;
  v_emp uuid;
BEGIN
  IF NOT coalesce((SELECT public.auth_can_edit_any(ARRAY['clientes'])), false) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  SELECT * INTO v FROM public.customers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_EXISTE'; END IF;
  IF v.anonimizada_at IS NOT NULL THEN RAISE EXCEPTION 'CLIENTE_ANONIMIZADO'; END IF;
  IF public.es_cliente_mostrador(v.name, v.erp_id) THEN RAISE EXCEPTION 'ES_MOSTRADOR'; END IF;
  IF p_fecha > (now() AT TIME ZONE 'America/El_Salvador')::date OR p_fecha < DATE '1900-01-01' THEN
    RAISE EXCEPTION 'NACIMIENTO_INVALIDO';
  END IF;
  IF v.fecha_nacimiento IS NOT DISTINCT FROM p_fecha THEN
    RETURN json_build_object('ok', true, 'cambios', 0);
  END IF;

  UPDATE public.customers SET fecha_nacimiento = p_fecha, updated_at = now() WHERE id = p_id;

  v_emp := (SELECT public.auth_employee_id());
  INSERT INTO public.customers_changelog
    (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre, erp_synced_at)
  SELECT p_id, 'fecha_nacimiento', v.fecha_nacimiento::text, p_fecha::text, v_emp,
         (SELECT e.name FROM public.employees e WHERE e.id = v_emp), now();

  RETURN json_build_object('ok', true, 'cambios', 1);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.cliente_nacimiento_guardar(bigint, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cliente_nacimiento_guardar(bigint, date) TO authenticated, service_role;
