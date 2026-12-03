-- El historial de precios de la ficha del producto, con su costo. La columna
-- `costo` se le quitó a `authenticated` el 2026-09-23 y la ficha la siguió
-- pidiendo directo: a quien ve costos le fallaba el historial entero (403), sin
-- aviso. Mismo molde y misma guarda que `get_precios_con_costo`.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.get_historial_precios_con_costo(p_product_id integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
    IF NOT (SELECT public.auth_no_bloqueado())
       OR NOT (SELECT public.auth_has_module_permission('productos_ver_costos', 'can_view')) THEN
        RETURN '[]'::json;
    END IF;
    RETURN coalesce((
        SELECT json_agg(json_build_object(
                   'id_presentacion', h.id_presentacion, 'valid_from', h.valid_from,
                   'vineta', h.vineta, 'descuento_1', h.descuento_1, 'vip', h.vip,
                   'clinica', h.clinica, 'mayoreo', h.mayoreo, 'premium', h.premium,
                   'precio_7', h.precio_7, 'costo', h.costo,
                   'presentaciones', json_build_object('tipo', pr.tipo))
               ORDER BY h.id_presentacion, h.valid_from)
          FROM public.product_precios_history h
          LEFT JOIN public.presentaciones pr ON pr.id = h.id_presentacion
         WHERE h.product_id = p_product_id), '[]'::json);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_historial_precios_con_costo(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_historial_precios_con_costo(integer) TO authenticated, service_role;
