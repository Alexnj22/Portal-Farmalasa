-- El canje de puntos en la caja pide «DUI visto» (2026-12-21).
-- Es el juez único: lo leen la ficha de la preventa y `preventa_directa_preparar`,
-- que ya rechaza cuando `puede_canjear` es falso.
-- Partió de la definición viva 37208b883bf5e1a6b28ca6f2aca427bb.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.preventa_puntos_del_cliente(p_customer bigint, p_excluir bigint DEFAULT NULL::bigint)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE c public.customers; v_saldo int; v_comp int; v_min int; v_puede boolean; v_sf int;
BEGIN
  SELECT * INTO c FROM public.customers WHERE id = p_customer;
  IF NOT FOUND THEN
    RETURN json_build_object('puede_canjear', false, 'saldo', 0, 'comprometidos', 0, 'disponibles', 0,
                             'minimo_canje', 100, 'tope', 10000, 'valor', 0.01, 'de_saldo_favor', 0);
  END IF;
  v_saldo := coalesce((public.puntos_estado_cuenta(c.id)->>'saldo')::numeric, 0)::int;
  SELECT coalesce(sum((pv.venta->>'puntos')::int), 0) INTO v_comp
    FROM public.preventas pv
   WHERE pv.customer_id = c.id AND pv.origen = 'directa' AND pv.estado IN ('enviando', 'viva', 'sin_enlace')
     AND pv.id IS DISTINCT FROM p_excluir AND coalesce((pv.venta->>'puntos')::int, 0) > 0;
  SELECT coalesce(minimo_canje, 100) INTO v_min FROM public.puntos_config LIMIT 1;
  -- Saldo a favor ya convertido en puntos (2026-11-21): se canjea entero
  -- aunque sea menos que el mínimo (un saldo de $0.60 no tenía cómo usarse).
  SELECT coalesce(sum(l.restantes), 0)::int INTO v_sf
    FROM public.puntos_lote l
   WHERE l.customer_id = public.puntos_titular(c.id) AND l.origen = 'saldo_favor' AND l.restantes > 0;
  IF v_sf > 0 THEN v_min := least(coalesce(v_min, 100), v_sf); END IF;
  v_puede := NOT public.cliente_es_generico(c.id) AND coalesce(c.acumula_puntos, true)
             AND c.acepta_programa_puntos IS DISTINCT FROM false AND c.tipo_persona IS DISTINCT FROM 'juridica'
             -- Nadie ha visto su DUI (2026-12-21): primero «DUI visto», ahí mismo.
             AND NOT public.cliente_por_confirmar(c.id);
  RETURN json_build_object('puede_canjear', v_puede, 'saldo', v_saldo, 'comprometidos', v_comp,
                           'disponibles', greatest(v_saldo - v_comp, 0), 'minimo_canje', coalesce(v_min, 100),
                           'tope', 10000, 'valor', 0.01, 'de_saldo_favor', v_sf,
                           'dui_por_confirmar', public.cliente_por_confirmar(c.id));
END $function$;
