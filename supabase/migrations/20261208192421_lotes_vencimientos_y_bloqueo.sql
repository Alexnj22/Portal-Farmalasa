SET lock_timeout = '5s';
-- Paso 7a: vencimientos y bloqueo por lote (2026-12-08).
-- Decisiones del usuario:
--   · «por vencer» lo decide la política de devolución de cada proveedor (ya
--     existe: `proveedores.meses_devolucion`, `get_product_vencimiento_policy`;
--     el límite de envío a Bodega es `limiteDeEnvioABodega` de
--     src/utils/plazoDeDevolucion.js). La lista trae 7 meses: el plazo más
--     largo (5) + el mes de viaje + margen, y lo no devolutivo se reporta
--     desde los 7 meses (210 días, la misma regla).
--   · un lote bloqueado (retiro o vencido) no se elige en la preventa —que
--     sale del portal— ni se traslada.

ALTER TABLE public.lotes
  ADD COLUMN IF NOT EXISTS bloqueado_at timestamptz,
  ADD COLUMN IF NOT EXISTS bloqueado_por uuid REFERENCES public.employees(id),
  ADD COLUMN IF NOT EXISTS bloqueo_motivo text;

-- El historial de bloqueos: append-only, no se purga.
CREATE TABLE IF NOT EXISTS public.lote_bloqueos (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lote_id      bigint NOT NULL REFERENCES public.lotes(id),
  accion       text NOT NULL CHECK (accion IN ('bloquear', 'desbloquear')),
  motivo       text,
  empleado_id  uuid NOT NULL REFERENCES public.employees(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lote_bloqueos_lote_idx ON public.lote_bloqueos (lote_id);
ALTER TABLE public.lote_bloqueos ENABLE ROW LEVEL SECURITY;
CREATE POLICY lote_bloqueos_select ON public.lote_bloqueos FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('inventario', 'can_view')));

-- La capacidad de bloquear: los mismos cargos que cambian precios (jefe de
-- compras y logística y administración). La pestaña la ve quien ve Inventario.
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit)
SELECT r.id, 'inventario_bloquear_lote', true, true
FROM public.roles r
WHERE r.id IN (2, 3, 12, 13, 33)
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.module_key = 'inventario_bloquear_lote');
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit)
SELECT rp.role_id, 'inventario_tab_vencimientos', true, false
FROM public.role_permissions rp
WHERE rp.module_key = 'inventario' AND rp.can_view
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = rp.role_id AND x.module_key = 'inventario_tab_vencimientos');

CREATE OR REPLACE FUNCTION public.lote_bloquear(p_lote_id bigint, p_bloquear boolean, p_motivo text DEFAULT NULL)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions AS $$
DECLARE v_emp uuid := public.auth_employee_id(); v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
BEGIN
  IF v_emp IS NULL OR NOT public.auth_can_edit_any(ARRAY['inventario_bloquear_lote']) THEN
    RAISE EXCEPTION 'No tienes permiso para bloquear lotes.' USING ERRCODE = '42501';
  END IF;
  IF p_bloquear AND v_motivo IS NULL THEN RAISE EXCEPTION 'Escribe por qué se bloquea.'; END IF;
  UPDATE lotes SET bloqueado_at = CASE WHEN p_bloquear THEN now() END,
                   bloqueado_por = CASE WHEN p_bloquear THEN v_emp END,
                   bloqueo_motivo = CASE WHEN p_bloquear THEN left(v_motivo, 300) END,
                   updated_at = now()
   WHERE id = p_lote_id AND (bloqueado_at IS NOT NULL) <> p_bloquear;
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM lotes WHERE id = p_lote_id) THEN RAISE EXCEPTION 'El lote no existe.'; END IF;
    RETURN json_build_object('ok', true, 'cambio', false);
  END IF;
  INSERT INTO lote_bloqueos (lote_id, accion, motivo, empleado_id)
  VALUES (p_lote_id, CASE WHEN p_bloquear THEN 'bloquear' ELSE 'desbloquear' END, v_motivo, v_emp);
  RETURN json_build_object('ok', true, 'cambio', true);
END $$;
REVOKE EXECUTE ON FUNCTION public.lote_bloquear(bigint, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lote_bloquear(bigint, boolean, text) TO authenticated, service_role;

-- Los lotes por vencer (o bloqueados) con su existencia por sucursal y la
-- política del proveedor. La existencia de un lote impreso es la de la copia;
-- la de uno que vive en GENERICO, el reparto por sucursal (es un cálculo y se
-- dice). `p_erp_sucursal` NULL = todas.
CREATE OR REPLACE FUNCTION public.vencimientos_json(p_erp_sucursal smallint DEFAULT NULL, p_meses integer DEFAULT 7)
RETURNS json LANGUAGE plpgsql STABLE
SET search_path = public, extensions AS $$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH ex AS (
      SELECT e.lote_id, e.erp_sucursal_id, e.existencia, false calculada
      FROM lote_existencias e JOIN lotes l ON l.id = e.lote_id
      WHERE NOT e.vencidos AND e.existencia > 0 AND NOT l.en_generico AND l.lote <> 'INICIAL'
      UNION ALL
      SELECT c.lote_id, c.erp_sucursal_id, c.existencia, true
      FROM lote_existencias_calculadas c JOIN lotes l ON l.id = c.lote_id
      WHERE c.existencia > 0 AND l.en_generico
    ),
    filas AS (
      SELECT l.id lote_id, l.product_id, p.nombre, l.lote, l.origen, l.vence, l.vineta, l.proveedor_nombre,
             l.bloqueado_at, l.bloqueo_motivo, ex.erp_sucursal_id, m.nombre sucursal, m.es_bodega, ex.existencia, ex.calculada
      FROM ex
      JOIN lotes l ON l.id = ex.lote_id
      JOIN products p ON p.id = l.product_id
      JOIN erp_sucursal_map m ON m.erp_sucursal_id = ex.erp_sucursal_id
      WHERE (p_erp_sucursal IS NULL OR ex.erp_sucursal_id = p_erp_sucursal)
        AND (l.bloqueado_at IS NOT NULL OR (l.vence IS NOT NULL AND l.vence <= (current_date + make_interval(months => greatest(1, least(p_meses, 24))))::date))
    ),
    pol AS (
      SELECT pr.id product_id, x.proveedor_nombre, x.meses_devolucion, x.es_devolutivo
      FROM (SELECT DISTINCT product_id id FROM filas) pr
      LEFT JOIN LATERAL public.get_product_vencimiento_policy(pr.id) x ON true
    )
    SELECT coalesce(json_agg(json_build_object(
             'lote_id', f.lote_id, 'product_id', f.product_id, 'nombre', f.nombre, 'lote', f.lote, 'origen', f.origen,
             'vence', f.vence, 'vineta', f.vineta, 'proveedor_compra', f.proveedor_nombre,
             'bloqueado', f.bloqueado_at IS NOT NULL, 'bloqueo_motivo', f.bloqueo_motivo,
             'erp_sucursal_id', f.erp_sucursal_id, 'sucursal', f.sucursal, 'es_bodega', f.es_bodega,
             'existencia', f.existencia, 'calculada', f.calculada,
             'politica', CASE WHEN pol.proveedor_nombre IS NULL THEN NULL ELSE json_build_object(
                'proveedor', pol.proveedor_nombre, 'meses_devolucion', pol.meses_devolucion, 'es_devolutivo', pol.es_devolutivo) END)
           ORDER BY f.vence NULLS LAST, f.nombre, f.lote, f.erp_sucursal_id), '[]'::json)
    FROM filas f LEFT JOIN pol ON pol.product_id = f.product_id
  );
END $$;
REVOKE EXECUTE ON FUNCTION public.vencimientos_json(smallint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vencimientos_json(smallint, integer) TO authenticated, service_role;

-- La preventa: cada lote dice si está bloqueado (la pantalla no deja elegirlo
-- y `preventa-caja` lo rechaza).
CREATE OR REPLACE FUNCTION public.preventa_lotes(p_branch bigint, p_ids integer[])
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN '[]'::json; END IF;
  IF cardinality(p_ids) > 60 THEN RAISE EXCEPTION 'Demasiados productos.'; END IF;
  RETURN (
    WITH filas AS (
      SELECT DISTINCT ON (v.erp_product_id, v.lote, v.fecha_vencimiento, upper(btrim(coalesce(v.presentacion, ''))), lower(coalesce(v.detalle, '')))
             v.erp_product_id AS producto_id, v.lote, v.fecha_vencimiento AS vence,
             coalesce(v.cantidad, 0) * coalesce(v.factor, 1) AS unidades
        FROM public.v_inventario_lotes v
        JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = v.erp_sucursal_id AND NOT m.es_bodega
       WHERE m.branch_id = p_branch AND v.erp_product_id = ANY (p_ids) AND NOT coalesce(v.is_vencidos, false)
    ), lotes AS (
      SELECT f.producto_id, f.lote, f.vence, sum(f.unidades)::int AS unidades,
             bool_or(l.bloqueado_at IS NOT NULL) AS bloqueado
        FROM filas f
        LEFT JOIN public.lotes l ON l.product_id = f.producto_id AND l.lote = public.lote_normal(f.lote) AND l.lote <> 'INICIAL'
       GROUP BY f.producto_id, f.lote, f.vence HAVING sum(f.unidades) > 0
    )
    SELECT coalesce(json_agg(json_build_object('producto_id', p.producto_id, 'lotes', p.lotes)), '[]'::json)
      FROM (SELECT producto_id,
                   json_agg(json_build_object('lote', lote, 'vence', vence, 'unidades', unidades, 'bloqueado', coalesce(bloqueado, false))
                            ORDER BY (upper(lote) = 'GENERICO') DESC, vence NULLS FIRST, lote) AS lotes
              FROM lotes GROUP BY producto_id) p
  );
END $function$;
