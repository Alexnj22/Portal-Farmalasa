SET lock_timeout = '5s';
-- El catálogo nace en el portal (plan 3.0, 2026-12-10). Mientras el ERP siga
-- conectado se puede crear o cambiar un producto directo allá; la copia de cada
-- 10 min lo trae y lo anota en `products_changelog`. Lo que la ficha del portal
-- escribe ya está en el espejo al llegar la copia, así que lo que la copia
-- detecta es lo que se hizo FUERA del portal. Medido al crearla: en 30 días,
-- 28 productos creados y 39 datos cambiados fuera del portal; los 28 sin la
-- categoría del portal.
-- `catalogo_fuera_del_portal_json` los lista con lo que les falta en el
-- portal; `catalogo_marcar_revisado` los saca de la lista hasta el próximo
-- cambio.

CREATE TABLE IF NOT EXISTS public.catalogo_revisiones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  revisado_por uuid NOT NULL REFERENCES public.employees(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS catalogo_revisiones_product_idx ON public.catalogo_revisiones (product_id, created_at DESC);
ALTER TABLE public.catalogo_revisiones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS catalogo_revisiones_select ON public.catalogo_revisiones;
CREATE POLICY catalogo_revisiones_select ON public.catalogo_revisiones FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('productos', 'can_view')));
REVOKE ALL ON public.catalogo_revisiones FROM anon;

CREATE OR REPLACE FUNCTION public.catalogo_fuera_del_portal_json(p_dias integer DEFAULT 30)
RETURNS json LANGUAGE plpgsql STABLE
SET search_path = public, extensions AS $$
DECLARE desde timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_dias, 30), 365)));
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH altas AS (
      SELECT p.id product_id, p.created_at cuando
      FROM products p
      WHERE p.created_at >= desde
        AND NOT EXISTS (SELECT 1 FROM producto_alta_portal a WHERE a.erp_product_id = p.id)
    ),
    cambios AS (
      SELECT c.product_id, json_agg(json_build_object('campo', c.campo, 'antes', c.valor_anterior,
               'despues', c.valor_nuevo, 'cuando', c.detected_at) ORDER BY c.detected_at DESC) lista,
             max(c.detected_at) ultimo
      FROM products_changelog c
      WHERE c.detected_at >= desde
      GROUP BY c.product_id
    ),
    todos AS (
      SELECT coalesce(a.product_id, c.product_id) product_id, a.cuando creado_fuera, c.lista,
             greatest(a.cuando, c.ultimo) ultimo
      FROM altas a FULL JOIN cambios c ON c.product_id = a.product_id
    ),
    rev AS (
      SELECT DISTINCT ON (r.product_id) r.product_id, r.created_at, r.revisado_por
      FROM catalogo_revisiones r WHERE r.product_id IN (SELECT product_id FROM todos)
      ORDER BY r.product_id, r.created_at DESC
    )
    SELECT coalesce(json_agg(json_build_object(
      'product_id', p.id, 'nombre', p.nombre, 'activo', p.activo,
      'creado_fuera', t.creado_fuera, 'cambios', coalesce(t.lista, '[]'::json), 'ultimo', t.ultimo,
      'falta', json_build_object(
        'categoria', nullif(btrim(coalesce(p.tipo_medicamento, '')), '') IS NULL,
        'principio_activo', nullif(btrim(coalesce(p.principio_activo, '')), '') IS NULL,
        'foto', nullif(btrim(coalesce(p.foto_url, '')), '') IS NULL),
      'revisado', rev.created_at IS NOT NULL AND rev.created_at >= t.ultimo,
      'revisado_at', rev.created_at
    ) ORDER BY t.ultimo DESC), '[]'::json)
    FROM todos t
    JOIN products p ON p.id = t.product_id
    LEFT JOIN rev ON rev.product_id = t.product_id
  );
END $$;
REVOKE EXECUTE ON FUNCTION public.catalogo_fuera_del_portal_json(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.catalogo_fuera_del_portal_json(integer) TO authenticated, service_role;

-- Marcar revisado: lo hace quien edita los datos del producto.
CREATE OR REPLACE FUNCTION public.catalogo_marcar_revisado(p_product_id integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE yo uuid := public.auth_employee_id();
BEGIN
  IF yo IS NULL OR NOT public.auth_can_edit_any(ARRAY['productos_editar_datos']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = p_product_id) THEN
    RAISE EXCEPTION 'El producto no existe.';
  END IF;
  INSERT INTO catalogo_revisiones (product_id, revisado_por) VALUES (p_product_id, yo);
END $$;
REVOKE EXECUTE ON FUNCTION public.catalogo_marcar_revisado(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.catalogo_marcar_revisado(integer) TO authenticated, service_role;
