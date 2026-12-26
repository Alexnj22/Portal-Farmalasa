-- El tope de códigos de WhatsApp lo cuenta la base, no la función de servidor.
-- Antes se contaba y luego se guardaba: varios pedidos a la vez veían el mismo
-- número y pasaban todos. Aquí se cuenta y se guarda con un candado.
-- Topes: 3 cada 15 minutos por cliente y también por número (varias cuentas no
-- pueden llenar de mensajes a la misma persona), y el del día al cambiar de número.
SET lock_timeout = '5s';

ALTER TABLE public.app_cliente_codigos_entrada ADD COLUMN IF NOT EXISTS telefono text;
COMMENT ON COLUMN public.app_cliente_codigos_entrada.telefono IS 'Los 8 números a los que se mandó el código. Se borra con la fila, al día.';
CREATE INDEX IF NOT EXISTS app_cliente_codigos_entrada_telefono_idx
  ON public.app_cliente_codigos_entrada (telefono, created_at);

CREATE FUNCTION public.app_cliente_codigo_crear(
  p_id uuid, p_customer bigint, p_telefono text, p_dispositivo text, p_hash text,
  p_al_verificar jsonb DEFAULT NULL, p_tope_del_dia integer DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SET search_path = public, extensions
AS $f$
BEGIN
  IF p_telefono IS NULL OR p_telefono !~ '^\d{8}$' THEN RAISE EXCEPTION 'TELEFONO_INVALIDO'; END IF;
  -- El CHECK de la tabla deja pasar un `al_verificar` vacío: aquí no.
  IF p_customer IS NULL AND NOT coalesce(p_al_verificar ? 'registro', false) THEN RAISE EXCEPTION 'CODIGO_SIN_DUENO'; END IF;
  -- Siempre primero el número y después el cliente: así dos pedidos no se traban.
  PERFORM pg_advisory_xact_lock(hashtextextended('codigo-whatsapp:tel:' || p_telefono, 0));
  IF p_customer IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('codigo-whatsapp:cli:' || p_customer, 0));
  END IF;

  -- `clock_timestamp`, no `now()`: con espera en el candado, `now()` es de antes.
  IF p_tope_del_dia IS NOT NULL AND (
       SELECT count(*) FROM app_cliente_codigos_entrada
        WHERE customer_id = p_customer AND al_verificar ->> 'cambio_telefono' IS NOT NULL
          AND created_at >= clock_timestamp() - interval '1 day') >= p_tope_del_dia THEN
    RETURN 'tope_del_dia';
  END IF;
  IF (SELECT count(*) FROM app_cliente_codigos_entrada
       WHERE telefono = p_telefono AND created_at >= clock_timestamp() - interval '15 minutes') >= 3
     OR (SELECT count(*) FROM app_cliente_codigos_entrada
          WHERE customer_id = p_customer AND created_at >= clock_timestamp() - interval '15 minutes') >= 3 THEN
    RETURN 'tope';
  END IF;

  INSERT INTO app_cliente_codigos_entrada (id, customer_id, telefono, dispositivo_id, codigo_hash, vence_at, al_verificar, created_at)
  VALUES (p_id, p_customer, p_telefono, p_dispositivo, p_hash, clock_timestamp() + interval '10 minutes', p_al_verificar, clock_timestamp());
  RETURN 'ok';
END $f$;
REVOKE ALL ON FUNCTION public.app_cliente_codigo_crear(uuid, bigint, text, text, text, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_cliente_codigo_crear(uuid, bigint, text, text, text, jsonb, integer) TO service_role;
