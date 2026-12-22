-- Al vincular un registro de la app, su correo y su fecha de nacimiento sólo
-- pasan a la ficha si el teléfono identifica a la persona. La misma regla de
-- las puertas. Necesita antes `telefono_compartido_no_abre_cuentas`.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.app_preregistro_completar_ficha(p_pre uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre   public.app_cliente_preregistros%ROWTYPE;
  v_cli   public.customers%ROWTYPE;
  v_tel   text;
  v_mail  text;
  v_correo text := 'sin_dato';
  v_nac    text := 'sin_dato';
BEGIN
  SELECT * INTO v_pre FROM public.app_cliente_preregistros WHERE id = p_pre;
  IF NOT FOUND OR v_pre.estado <> 'vinculado' OR v_pre.customer_id IS NULL THEN
    RETURN json_build_object('ok', false, 'motivo', 'no_vinculado');
  END IF;

  SELECT * INTO v_cli FROM public.customers WHERE id = v_pre.customer_id FOR UPDATE;
  IF NOT FOUND OR v_cli.anonimizada_at IS NOT NULL OR v_cli.deshabilitada_at IS NOT NULL THEN
    RETURN json_build_object('ok', false, 'motivo', 'ficha_no_disponible');
  END IF;

  -- Regla 2: el teléfono del pre-registro tiene que ser de la ficha.
  v_tel := right(regexp_replace(coalesce(v_pre.telefono, ''), '\D', '', 'g'), 8);
  -- Uno que está en muchas fichas no prueba que sea la misma persona.
  IF length(v_tel) <> 8 OR NOT public.telefono_identifica(v_tel) OR v_tel NOT IN (
       right(regexp_replace(coalesce(v_cli.phone, ''), '\D', '', 'g'), 8),
       right(regexp_replace(coalesce(v_cli.telefono2, ''), '\D', '', 'g'), 8)) THEN
    RETURN json_build_object('ok', false, 'motivo', 'telefono_no_coincide');
  END IF;

  -- Correo.
  v_mail := lower(btrim(coalesce(v_pre.email, '')));
  IF v_mail ~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' AND length(v_mail) <= 254 THEN
    IF nullif(btrim(coalesce(v_cli.email, '')), '') IS NULL THEN
      UPDATE public.customers SET email = v_mail, updated_at = now() WHERE id = v_cli.id;
      INSERT INTO public.customers_changelog
        (customer_id, campo, valor_anterior, valor_nuevo, changed_by, changed_by_nombre)
      VALUES (v_cli.id, 'email', v_cli.email, v_mail, NULL, 'App de clientes (alta)');
      v_correo := 'ficha';
    ELSIF lower(btrim(v_cli.email)) = v_mail THEN
      v_correo := 'ya_estaba';
    ELSE
      INSERT INTO public.app_cliente_correos (customer_id, correo)
      SELECT v_cli.id, v_mail
      WHERE NOT EXISTS (SELECT 1 FROM public.app_cliente_correos
                        WHERE customer_id = v_cli.id AND correo = v_mail);
      v_correo := 'libreta';
    END IF;
  END IF;

  -- Nacimiento.
  IF v_pre.fecha_nacimiento IS NOT NULL THEN
    IF v_cli.fecha_nacimiento IS NULL THEN
      UPDATE public.customers SET fecha_nacimiento = v_pre.fecha_nacimiento, updated_at = now()
       WHERE id = v_cli.id;
      v_nac := 'ficha';
    ELSE
      v_nac := 'ya_tenia';
    END IF;
  END IF;

  IF v_correo IN ('ficha', 'libreta') OR v_nac = 'ficha' THEN
    INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details)
    VALUES (NULL, 'App de clientes', 'app_preregistro_completar_ficha', v_cli.id::text,
            jsonb_build_object('preregistro_id', p_pre, 'customer_id', v_cli.id,
                               'correo', v_correo, 'nacimiento', v_nac));
  END IF;

  RETURN json_build_object('ok', true, 'customer_id', v_cli.id, 'correo', v_correo, 'nacimiento', v_nac);
END;
$function$;
