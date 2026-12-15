SET lock_timeout = '5s';

-- Venta perdida: qué médico lo recetó (decisión del usuario, 2026-12-15).
-- Así se sabe qué receta un médico y que no tenemos, para comprarlo. El médico
-- se busca entre los guardados y, si no está, se consulta y se guarda como en
-- Preventa (buscar_medicos_ids → consultar-profesional-cssp →
-- buscar_o_crear_medico). Opcional: la venta perdida se puede anotar sin él.

ALTER TABLE public.ventas_perdidas
  ADD COLUMN IF NOT EXISTS medico_id bigint REFERENCES public.medicos(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ventas_perdidas_medico_id_idx
  ON public.ventas_perdidas (medico_id) WHERE medico_id IS NOT NULL;
COMMENT ON COLUMN public.ventas_perdidas.medico_id IS 'El médico que lo recetó, si el cliente lo dijo.';

-- Para Compras: lo que se perdió y que un médico receta, de más a menos veces.
CREATE OR REPLACE FUNCTION public.ventas_perdidas_por_medico(p_desde date DEFAULT NULL, p_hasta date DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_desde date := coalesce(p_desde, (now() AT TIME ZONE 'America/El_Salvador')::date - 90);
  v_hasta date := coalesce(p_hasta, (now() AT TIME ZONE 'America/El_Salvador')::date);
BEGIN
  IF NOT public.auth_has_module_permission('ventas_perdidas', 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT json_agg(to_json(t) ORDER BY t.veces DESC, t.ultima DESC)
      FROM (
        SELECT m.id AS medico_id, m.nombre AS medico, m.numero_junta,
               vp.erp_product_id,
               coalesce(p.nombre, max(vp.descripcion), max(vp.producto_buscado)) AS producto,
               coalesce(max(vp.principio_activo), max(p.principio_activo)) AS principio_activo,
               count(*)::int AS veces,
               sum(vp.cantidad)::int AS unidades,
               coalesce(json_agg(DISTINCT b.name) FILTER (WHERE b.name IS NOT NULL), '[]'::json) AS sucursales,
               max(vp.created_at) AS ultima
          FROM public.ventas_perdidas vp
          JOIN public.medicos m ON m.id = vp.medico_id
          LEFT JOIN public.products p ON p.id = vp.erp_product_id
          LEFT JOIN public.branches b ON b.id = vp.branch_id
         WHERE vp.created_at >= v_desde::timestamp AT TIME ZONE 'America/El_Salvador'
           AND vp.created_at <  (v_hasta + 1)::timestamp AT TIME ZONE 'America/El_Salvador'
         GROUP BY m.id, m.nombre, m.numero_junta, vp.erp_product_id, p.nombre,
                  CASE WHEN vp.erp_product_id IS NULL THEN upper(btrim(coalesce(vp.descripcion, vp.producto_buscado))) END
      ) t), '[]'::json);
END $$;

REVOKE EXECUTE ON FUNCTION public.ventas_perdidas_por_medico(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ventas_perdidas_por_medico(date, date) TO authenticated, service_role;
