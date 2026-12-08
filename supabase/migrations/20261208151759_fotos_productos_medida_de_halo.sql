SET lock_timeout = '5s';

-- Cuánto halo claro tiene la foto de cada producto (2026-12-08): la parte del
-- contorno que es blanca o gris claro, de 0 a 1. Una foto con el fondo pegado
-- (JPG) vale 1. Lo usa la revisión de Completados para mostrar primero las
-- peores. Va con la dirección medida: si la foto cambia, la medida vieja no
-- cuenta hasta que se mida la nueva.
CREATE TABLE IF NOT EXISTS public.producto_foto_medida (
    product_id integer PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
    foto_url   text NOT NULL,
    halo       real NOT NULL CHECK (halo >= 0 AND halo <= 1),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.producto_foto_medida ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS producto_foto_medida_select ON public.producto_foto_medida;
CREATE POLICY producto_foto_medida_select ON public.producto_foto_medida FOR SELECT TO authenticated
    USING ((SELECT public.auth_has_module_permission('fotos_productos', 'can_view'))
        OR (SELECT public.auth_can_edit_any(ARRAY['productos', 'dash_srs_inv'])));
REVOKE ALL ON public.producto_foto_medida FROM anon;

-- La anota quien guarda la foto (el navegador la mide al subirla).
CREATE OR REPLACE FUNCTION public.medir_foto_producto(p_product_id integer, p_foto_url text, p_halo real)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
BEGIN
    IF NOT (SELECT public.auth_can_edit_any(ARRAY['fotos_productos', 'productos', 'dash_srs_inv'])) THEN
        RAISE EXCEPTION 'PERMISSION_DENIED: sin permiso de fotos de productos' USING ERRCODE = '42501';
    END IF;
    IF p_halo IS NULL OR p_halo < 0 OR p_halo > 1 OR coalesce(p_foto_url, '') = '' THEN
        RAISE EXCEPTION 'MEDIDA_INVALIDA';
    END IF;
    INSERT INTO public.producto_foto_medida (product_id, foto_url, halo)
    VALUES (p_product_id, p_foto_url, p_halo)
    ON CONFLICT (product_id) DO UPDATE
       SET foto_url = EXCLUDED.foto_url, halo = EXCLUDED.halo, updated_at = now();
END;
$$;
REVOKE EXECUTE ON FUNCTION public.medir_foto_producto(integer, text, real) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.medir_foto_producto(integer, text, real) TO authenticated, service_role;

-- La cola de revisión: primero las de más halo. Una foto JPG cuenta como 1
-- (fondo pegado); sin medida vigente, después de las medidas.
CREATE OR REPLACE FUNCTION public.cola_revision_carga(p_limite integer DEFAULT 30, p_saltar integer[] DEFAULT NULL::integer[])
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_res json;
BEGIN
    IF NOT ((SELECT public.auth_has_module_permission('fotos_productos', 'can_view'))
            OR (SELECT public.auth_can_edit_any(ARRAY['productos', 'dash_srs_inv']))) THEN
        RAISE EXCEPTION 'PERMISSION_DENIED: sin permiso de fotos de productos' USING ERRCODE = '42501';
    END IF;
    WITH hechos AS (
        SELECT l.product_id, max(l.created_at) AS ultimo
          FROM public.producto_carga_log l
          JOIN public.products p ON p.id = l.product_id AND p.activo
         GROUP BY l.product_id
    ), estado AS (
        SELECT h.product_id, h.ultimo,
               EXISTS (SELECT 1 FROM public.producto_carga_revision r
                        WHERE r.product_id = h.product_id AND r.created_at >= h.ultimo) AS revisado,
               CASE WHEN p.foto_url ~* '\.jpe?g(\?|$)' THEN 1::real
                    WHEN m.foto_url = p.foto_url THEN m.halo END AS halo
          FROM hechos h
          JOIN public.products p ON p.id = h.product_id
          LEFT JOIN public.producto_foto_medida m ON m.product_id = h.product_id
    )
    SELECT json_build_object(
        'pendientes', count(*) FILTER (WHERE NOT revisado),
        'confirmados', count(*) FILTER (WHERE revisado),
        'ids', coalesce((SELECT json_agg(x.product_id ORDER BY x.halo DESC NULLS LAST, x.ultimo DESC)
                           FROM (SELECT e2.product_id, e2.ultimo, e2.halo FROM estado e2
                                  WHERE NOT e2.revisado
                                    AND (p_saltar IS NULL OR NOT (e2.product_id = ANY (p_saltar)))
                                  ORDER BY e2.halo DESC NULLS LAST, e2.ultimo DESC
                                  LIMIT least(greatest(coalesce(p_limite, 30), 1), 100)) x), '[]'::json))
      INTO v_res
      FROM estado;
    RETURN v_res;
END;
$function$;
