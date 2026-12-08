-- Fotos de productos · revisar lo completado (2026-12-07).
-- Pedido del usuario: en «Completados», pasar uno por uno y decir «se ve bien»
-- o abrirlo para corregir, y saber cuáles quedaron confirmados.
--
-- Una confirmación vale para lo que había AL confirmar: si después alguien
-- vuelve a guardar foto o principio (otra fila en producto_carga_log), el
-- producto vuelve a «por revisar». Por eso no es una columna en products: se
-- compara la última confirmación contra el último guardado.
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.producto_carga_revision (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id  integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    employee_id uuid    NOT NULL REFERENCES public.employees(id),
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_producto_carga_revision_prod ON public.producto_carga_revision (product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_producto_carga_revision_emp ON public.producto_carga_revision (employee_id);
CREATE INDEX IF NOT EXISTS idx_producto_carga_log_prod_fecha ON public.producto_carga_log (product_id, created_at DESC);

ALTER TABLE public.producto_carga_revision ENABLE ROW LEVEL SECURITY;
-- Se lee como el registro de carga. Se escribe sólo por revisar_carga_producto (DEFINER):
-- sin policy de INSERT/UPDATE/DELETE, nadie firma una revisión con el nombre de otro.
DROP POLICY IF EXISTS producto_carga_revision_select ON public.producto_carga_revision;
CREATE POLICY producto_carga_revision_select ON public.producto_carga_revision FOR SELECT TO authenticated
    USING ((SELECT public.auth_has_module_permission('fotos_productos', 'can_view'))
        OR (SELECT public.auth_can_edit_any(ARRAY['productos', 'dash_srs_inv'])));
REVOKE ALL ON public.producto_carga_revision FROM anon;

-- «Se ve bien»: confirma el producto tal como está ahora.
CREATE OR REPLACE FUNCTION public.revisar_carga_producto(p_product_id integer)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE
    v_yo uuid := public.auth_employee_id();
BEGIN
    IF NOT (SELECT public.auth_can_edit_any(ARRAY['fotos_productos', 'productos', 'dash_srs_inv'])) THEN
        RAISE EXCEPTION 'PERMISSION_DENIED: sin permiso de fotos de productos' USING ERRCODE = '42501';
    END IF;
    IF v_yo IS NULL THEN RAISE EXCEPTION 'SIN_FICHA: la sesión no tiene ficha de empleado'; END IF;
    PERFORM 1 FROM public.products WHERE id = p_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_EXISTE: %', p_product_id; END IF;
    INSERT INTO public.producto_carga_revision (product_id, employee_id) VALUES (p_product_id, v_yo);
    RETURN json_build_object('product_id', p_product_id, 'ok', true);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.revisar_carga_producto(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revisar_carga_producto(integer) TO authenticated, service_role;

-- Lo que falta revisar: productos activos con algo guardado desde esta pantalla
-- y sin confirmación posterior a su último guardado. El último guardado primero.
-- Devuelve los ids (la ficha de cada uno sale de cola_carga_productos) y las cuentas.
CREATE OR REPLACE FUNCTION public.cola_revision_carga(p_limite integer DEFAULT 30, p_saltar integer[] DEFAULT NULL)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions AS $$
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
                        WHERE r.product_id = h.product_id AND r.created_at >= h.ultimo) AS revisado
          FROM hechos h
    )
    SELECT json_build_object(
        'pendientes', count(*) FILTER (WHERE NOT revisado),
        'confirmados', count(*) FILTER (WHERE revisado),
        'ids', coalesce((SELECT json_agg(x.product_id ORDER BY x.ultimo DESC)
                           FROM (SELECT e2.product_id, e2.ultimo FROM estado e2
                                  WHERE NOT e2.revisado
                                    AND (p_saltar IS NULL OR NOT (e2.product_id = ANY (p_saltar)))
                                  ORDER BY e2.ultimo DESC
                                  LIMIT least(greatest(coalesce(p_limite, 30), 1), 100)) x), '[]'::json))
      INTO v_res
      FROM estado;
    RETURN v_res;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.cola_revision_carga(integer, integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cola_revision_carga(integer, integer[]) TO authenticated, service_role;

-- La ficha dice si ya está confirmada (para la lista de Completados).
-- Partiendo de la definición viva del 2026-12-07; sólo se agrega 'revisado'.
CREATE OR REPLACE FUNCTION public.cola_carga_productos(p_falta text DEFAULT 'cualquiera'::text, p_ids integer[] DEFAULT NULL::integer[], p_limite integer DEFAULT 40)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_yo uuid := public.auth_employee_id();
    v_res json;
BEGIN
    IF NOT ((SELECT public.auth_has_module_permission('fotos_productos', 'can_view'))
            OR (SELECT public.auth_can_edit_any(ARRAY['productos', 'dash_srs_inv']))) THEN
        RAISE EXCEPTION 'PERMISSION_DENIED: sin permiso de fotos de productos' USING ERRCODE = '42501';
    END IF;

    WITH ventas AS (
        SELECT erp_product_id AS id, sum(coalesce(units_sold_6m, 0)) AS u
          FROM public.product_stock_params GROUP BY 1
    ), tomas AS (
        SELECT t.product_id, t.employee_id, e.name
          FROM public.producto_carga_tomas t JOIN public.employees e ON e.id = t.employee_id
         WHERE t.tomado_el > now() - interval '15 minutes'
    ), base AS (
        SELECT p.id, p.nombre, p.codigo_barras, p.foto_url, p.principio_activo,
               l.nombre AS laboratorio,
               coalesce(p.foto_url, '') = '' AS falta_foto,
               (coalesce(p.principio_activo, '') = '' AND NOT coalesce(p.sin_principio_activo, false)) AS falta_principio,
               coalesce(v.u, 0) AS ventas,
               tm.employee_id AS tomado_por_id, tm.name AS tomado_por
          FROM public.products p
          LEFT JOIN public.laboratorios l ON l.id = p.laboratorio_id
          LEFT JOIN ventas v ON v.id = p.id
          LEFT JOIN tomas tm ON tm.product_id = p.id
         WHERE p.activo AND (p_ids IS NULL OR p.id = ANY (p_ids))
    ), elegidos AS (
        SELECT b.*, row_number() OVER (ORDER BY
                   array_position(p_ids, b.id),
                   (b.tomado_por_id IS NOT DISTINCT FROM v_yo) DESC,
                   b.ventas DESC, b.nombre) AS orden
          FROM base b
         WHERE p_ids IS NOT NULL
            OR ((CASE p_falta WHEN 'foto' THEN b.falta_foto
                              WHEN 'principio' THEN b.falta_principio
                              ELSE (b.falta_foto OR b.falta_principio) END)
                AND (b.tomado_por_id IS NULL OR b.tomado_por_id = v_yo))
         ORDER BY orden
         LIMIT least(greatest(coalesce(p_limite, 40), 1), 100)
    )
    SELECT coalesce(json_agg(json_build_object(
               'id', x.id, 'nombre', x.nombre, 'codigo_barras', x.codigo_barras,
               'foto_url', x.foto_url, 'principio_activo', x.principio_activo,
               'laboratorio', x.laboratorio, 'falta_foto', x.falta_foto,
               'falta_principio', x.falta_principio,
               'tomado_por', CASE WHEN x.tomado_por_id IS DISTINCT FROM v_yo THEN x.tomado_por END,
               'principios', (SELECT coalesce(json_agg(json_build_object('nombre', a.nombre, 'concentracion', a.concentracion) ORDER BY a.orden), '[]'::json)
                                FROM public.product_active_principles a WHERE a.product_id = x.id),
               'revisado', EXISTS (SELECT 1 FROM public.producto_carga_revision r
                                    WHERE r.product_id = x.id
                                      AND r.created_at >= (SELECT max(lg.created_at) FROM public.producto_carga_log lg WHERE lg.product_id = x.id))
           ) ORDER BY x.orden), '[]'::json)
      INTO v_res
      FROM elegidos x;
    RETURN v_res;
END;
$function$;
