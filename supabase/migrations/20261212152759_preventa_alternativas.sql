SET lock_timeout = '5s';
-- Ola de la venta (10, usuario 2026-12-11): en la venta, las alternativas del
-- mismo principio activo CON EXISTENCIA EN LA SUCURSAL. La misma clave y los
-- mismos filtros que `app_catalogo_mismo_principio` (la app de clientes, que
-- mira toda la red), pero la existencia es la de la sala que vende, sin
-- vencidos, y se devuelve cuánto hay.
CREATE OR REPLACE FUNCTION public.preventa_alternativas(p_branch bigint, p_product integer)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_clave text; v_erp int; v_res json;
BEGIN
  IF NOT public.preventa_puede(public.auth_employee_id(), p_branch, 'can_view') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map WHERE branch_id = p_branch AND NOT es_bodega;
  IF v_erp IS NULL THEN RETURN '[]'::json; END IF;
  SELECT upper(regexp_replace(trim(public.f_unaccent(p.principio_activo)), '\s+', ' ', 'g')) INTO v_clave
    FROM public.products p WHERE p.id = p_product;
  IF v_clave IS NULL OR length(v_clave) < 3 OR v_clave IN ('NO APLICA', 'INSUMO') THEN RETURN '[]'::json; END IF;

  SELECT json_agg(r ORDER BY r.sugerido DESC, r.precio NULLS LAST, r.id) INTO v_res FROM (
    SELECT c.id, c.nombre, c.foto, c.principio_activo, c.bajo_receta, c.es_antibiotico, c.sugerido, c.existencia,
           pr.precio, pr.presentacion, pr.factor
      FROM (
        SELECT p.id, p.nombre, p.foto_url AS foto, p.principio_activo,
               (coalesce(p.es_antibiotico, false) OR coalesce(p.requiere_receta, false)) AS bajo_receta,
               coalesce(p.es_antibiotico, false) AS es_antibiotico,
               coalesce(l.sugerir_en_app, false) AS sugerido, ex.existencia
          FROM public.products p
          LEFT JOIN public.laboratorios l ON l.id = p.laboratorio_id
          CROSS JOIN LATERAL (SELECT sum(i.cantidad) AS existencia FROM public.inventory i
                               WHERE i.erp_product_id = p.id AND i.erp_sucursal_id = v_erp
                                 AND i.cantidad > 0 AND NOT coalesce(i.is_vencidos, false)) ex
         WHERE p.principio_activo IS NOT NULL
           AND p.id <> p_product
           AND upper(regexp_replace(trim(public.f_unaccent(p.principio_activo)), '\s+', ' ', 'g')) = v_clave
           AND p.activo IS DISTINCT FROM false AND NOT coalesce(p.oculto_en_ventas, false)
           AND ex.existencia > 0
      ) c
      LEFT JOIN LATERAL (
        -- El precio de viñeta de la presentación más chica (la unidad que se vende suelta).
        SELECT round(pp.vineta, 2) AS precio, pre.tipo AS presentacion, coalesce(pp.factor, 1) AS factor
          FROM public.product_precios pp LEFT JOIN public.presentaciones pre ON pre.id = pp.id_presentacion
         WHERE pp.product_id = c.id AND pp.activo AND pp.vineta > 0
         ORDER BY coalesce(pp.factor, 1), pp.vineta DESC LIMIT 1
      ) pr ON true
     LIMIT 40
  ) r;
  RETURN coalesce(v_res, '[]'::json);
END $f$;
REVOKE EXECUTE ON FUNCTION public.preventa_alternativas(bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preventa_alternativas(bigint, integer) TO authenticated, service_role;
