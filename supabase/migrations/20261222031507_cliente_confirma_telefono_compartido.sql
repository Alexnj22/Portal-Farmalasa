-- El teléfono solo confirma al cliente para usar su saldo a favor. Con un
-- número que está en muchas fichas esa prueba no vale: la misma regla que las
-- puertas de la app. Necesita antes `telefono_compartido_no_abre_cuentas`.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.cliente_confirma(p_customer_id bigint, p_prueba text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_txt text := left(btrim(coalesce(p_prueba, '')), 300);
  v_cod text; v_num text; v_tit bigint;
BEGIN
  IF p_customer_id IS NULL OR v_txt = '' THEN RETURN NULL; END IF;
  IF v_txt ~* '[?&]codigo=' THEN
    v_txt := coalesce(substring(v_txt FROM '(?i)[?&]codigo=([^&#[:space:]]*)'), '');
  END IF;
  v_cod := upper(regexp_replace(v_txt, '[^A-Za-z0-9]', '', 'g'));
  v_num := regexp_replace(v_txt, '\D', '', 'g');
  v_tit := public.puntos_titular(p_customer_id);

  IF v_cod ~ '^[ACDEFGHJKMNPQRTUVWXY34679]{7}$' THEN
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.puntos_codigo_acceso k
                              WHERE k.codigo = v_cod AND k.customer_id IN (p_customer_id, v_tit))
                THEN 'tarjeta' END;
  ELSIF v_cod ~ '^[0-9]+$' AND length(v_num) = 9 THEN
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.customers c WHERE c.id IN (p_customer_id, v_tit)
                              AND regexp_replace(coalesce(c.dui, ''), '\D', '', 'g') = v_num)
                THEN 'dui' END;
  ELSIF v_cod ~ '^[0-9]+$' AND length(v_num) BETWEEN 8 AND 11 THEN
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.customers c WHERE c.id IN (p_customer_id, v_tit)
                              AND right(v_num, 8) IN (right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 8),
                                                      right(regexp_replace(coalesce(c.telefono2, ''), '\D', '', 'g'), 8))
                              AND length(regexp_replace(coalesce(c.phone, '') || coalesce(c.telefono2, ''), '\D', '', 'g')) >= 8)
                     -- Un número de muchas fichas o de una sucursal no prueba nada.
                     AND public.telefono_identifica(v_num)
                THEN 'telefono' END;
  END IF;
  RETURN NULL;
END;
$function$;
