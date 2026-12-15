SET lock_timeout = '5s';

-- Reportar un error: precio y código (decisión del usuario, 2026-12-15).
-- PRECIO: se dice el motivo (la viñeta no coincide / el precio tiene algo raro
-- / otro). Con viñeta, el precio que trae el producto; el portal sugiere a qué
-- presentación corresponde (la de viñeta más parecida) o, si ninguna está a
-- menos de 25 %, que parece una presentación nueva. Llega como solicitud:
-- nada cambia solo; quien la atiende abre la ficha y cambia el precio o crea
-- la presentación (mientras el portal esté conectado, eso se escribe primero
-- en el sistema de ventas).
-- CÓDIGO: se escanea el correcto. Si el producto ya lo tiene, se dice y no se
-- reporta. Si es de otro producto, va como error. Si es nuevo, va como
-- solicitud y, al marcarla corregida, el código se agrega solo a
-- producto_codigos (que el buscador ya lee).
-- Estas dos solicitudes le llegan a Jefe/a de Compras y Logística (12),
-- Supervisor/a de Ventas (13) y Jefe/a de Talento Humano (11).

ALTER TABLE public.producto_errores_reportados
  ADD COLUMN IF NOT EXISTS motivo_precio text
    CHECK (motivo_precio IS NULL OR motivo_precio IN ('vineta_no_coincide', 'precio_irregular', 'otro')),
  ADD COLUMN IF NOT EXISTS precio_vineta numeric(10,2) CHECK (precio_vineta IS NULL OR precio_vineta > 0),
  ADD COLUMN IF NOT EXISTS presentacion_sugerida jsonb,
  ADD COLUMN IF NOT EXISTS codigo_escaneado text
    CHECK (codigo_escaneado IS NULL OR codigo_escaneado ~ '^[0-9A-Za-z-]{4,30}$');

DROP FUNCTION IF EXISTS public.reportar_error_producto(integer, text, text, bigint);

CREATE OR REPLACE FUNCTION public.reportar_error_producto(
  p_product integer, p_tipo text, p_detalle text, p_branch bigint DEFAULT NULL,
  p_motivo_precio text DEFAULT NULL, p_precio_vineta numeric DEFAULT NULL, p_codigo text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp uuid := public.auth_employee_id(); e public.employees; p public.products; v_id bigint; v_gente uuid[]; v_suc text;
  v_cod text; v_otro text; v_sug jsonb; v_det text := nullif(btrim(coalesce(p_detalle, '')), '');
  v_solicitud boolean := false;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = v_emp AND status = 'ACTIVO';
  IF e.id IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM public.products WHERE id = p_product;
  IF p.id IS NULL THEN RAISE EXCEPTION 'Ese producto no existe.'; END IF;
  IF p_tipo IS NULL OR p_tipo NOT IN ('foto', 'precio', 'presentacion', 'nombre', 'codigo', 'categoria', 'otro') THEN
    RAISE EXCEPTION 'Elige qué está mal.';
  END IF;

  IF p_tipo = 'precio' AND p_motivo_precio IS NOT NULL THEN
    IF p_motivo_precio NOT IN ('vineta_no_coincide', 'precio_irregular', 'otro') THEN
      RAISE EXCEPTION 'Elige por qué está mal el precio.';
    END IF;
    IF p_motivo_precio = 'vineta_no_coincide' THEN
      IF coalesce(p_precio_vineta, 0) <= 0 THEN RAISE EXCEPTION 'Escribe el precio de la viñeta.'; END IF;
      -- La presentación de viñeta más parecida; a más de 25 % ninguna se parece.
      SELECT CASE WHEN abs(pp.vineta - p_precio_vineta) / p_precio_vineta <= 0.25
                  THEN jsonb_build_object('id_presentacion', pp.id_presentacion, 'presentacion', pre.tipo,
                                          'factor', coalesce(pp.factor, 1), 'precio_actual', round(pp.vineta, 2), 'nueva', false)
                  ELSE jsonb_build_object('nueva', true) END
        INTO v_sug
        FROM public.product_precios pp LEFT JOIN public.presentaciones pre ON pre.id = pp.id_presentacion
       WHERE pp.product_id = p_product AND pp.activo AND pp.vineta > 0
       ORDER BY abs(pp.vineta - p_precio_vineta), coalesce(pp.factor, 1) LIMIT 1;
      v_sug := coalesce(v_sug, jsonb_build_object('nueva', true));
      v_det := coalesce(v_det, 'La viñeta dice $' || to_char(p_precio_vineta, 'FM999990.00') || '.');
      v_solicitud := true;
    ELSIF p_motivo_precio = 'precio_irregular' THEN
      v_solicitud := true;
    END IF;
  END IF;

  IF p_tipo = 'codigo' AND nullif(btrim(coalesce(p_codigo, '')), '') IS NOT NULL THEN
    v_cod := upper(regexp_replace(p_codigo, '\s', '', 'g'));
    IF v_cod !~ '^[0-9A-Z-]{4,30}$' THEN RAISE EXCEPTION 'Ese código no se pudo leer. Vuelve a escanearlo.'; END IF;
    IF upper(btrim(coalesce(p.codigo_barras, ''))) = v_cod
       OR EXISTS (SELECT 1 FROM public.producto_codigos c WHERE c.product_id = p_product AND upper(c.codigo) = v_cod) THEN
      RETURN json_build_object('id', NULL, 'ya_lo_tiene', true, 'repetido', false, 'avisados', 0);
    END IF;
    SELECT x.nombre INTO v_otro FROM (
      SELECT o.nombre FROM public.products o WHERE o.id <> p_product AND upper(btrim(coalesce(o.codigo_barras, ''))) = v_cod
      UNION ALL
      SELECT o.nombre FROM public.producto_codigos c JOIN public.products o ON o.id = c.product_id
       WHERE c.product_id <> p_product AND upper(c.codigo) = v_cod) x LIMIT 1;
    v_det := coalesce(v_det, '') || CASE WHEN v_det IS NULL THEN '' ELSE ' ' END
             || CASE WHEN v_otro IS NOT NULL THEN 'El código ' || v_cod || ' ya es de ' || v_otro || '.'
                     ELSE 'El código correcto es ' || v_cod || '.' END;
    IF v_otro IS NOT NULL THEN v_cod := NULL; END IF;  -- ése no se agrega al confirmar
    v_solicitud := true;
  END IF;

  IF v_det IS NULL THEN RAISE EXCEPTION 'Escribe qué está mal.'; END IF;
  -- Un mismo reporte abierto no se repite: se suma al que ya está.
  SELECT id INTO v_id FROM public.producto_errores_reportados
   WHERE product_id = p_product AND tipo = p_tipo AND estado = 'pendiente' AND reportado_por = v_emp LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN json_build_object('id', v_id, 'repetido', true, 'avisados', 0); END IF;

  INSERT INTO public.producto_errores_reportados
    (product_id, branch_id, reportado_por, tipo, detalle, motivo_precio, precio_vineta, presentacion_sugerida, codigo_escaneado)
  VALUES (p_product, coalesce(p_branch, e.branch_id), v_emp, p_tipo, left(v_det, 500),
          CASE WHEN p_tipo = 'precio' THEN p_motivo_precio END,
          CASE WHEN p_motivo_precio = 'vineta_no_coincide' THEN round(p_precio_vineta, 2) END,
          v_sug, v_cod)
  RETURNING id INTO v_id;

  SELECT name INTO v_suc FROM public.branches WHERE id = coalesce(p_branch, e.branch_id);
  IF v_solicitud THEN
    SELECT array_agg(x.id) INTO v_gente FROM public.employees x
     WHERE x.status = 'ACTIVO' AND (x.tipo_ficha IS NULL OR x.tipo_ficha = 'empleado')
       AND (x.role_id IN (11, 12, 13) OR x.secondary_role_id IN (11, 12, 13));
  ELSE
    SELECT array_agg(x.id) INTO v_gente FROM public.employees x
     WHERE x.status = 'ACTIVO' AND (x.tipo_ficha IS NULL OR x.tipo_ficha = 'empleado')
       AND (x.role_id IN (12, 14, 15, 2, 3, 11, 13) OR x.secondary_role_id IN (12, 14, 15));
  END IF;
  IF v_gente IS NOT NULL THEN
    PERFORM public.notify_employees(v_gente, 'PRODUCTO_ERROR_REPORTADO', 'Error en un producto',
      p.nombre || ': ' || CASE p_tipo WHEN 'foto' THEN 'la foto' WHEN 'precio' THEN 'el precio'
                                       WHEN 'presentacion' THEN 'la presentación' WHEN 'nombre' THEN 'el nombre'
                                       WHEN 'codigo' THEN 'el código' WHEN 'categoria' THEN 'la categoría' ELSE 'otro dato' END
        || '. ' || rtrim(left(v_det, 160), '. ') || '.'
        || ' Lo reporta ' || coalesce(e.nombre_corto, e.name) || coalesce(' en ' || v_suc, '') || '.',
      '/recetas-y-reportes?tab=errores', jsonb_build_object('reporte_id', v_id, 'product_id', p_product), false, coalesce(p_branch, e.branch_id)::int);
  END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'PRODUCTO_ERROR_REPORTADO', v_id::text,
          jsonb_build_object('product_id', p_product, 'tipo', p_tipo, 'detalle', v_det, 'motivo_precio', p_motivo_precio,
                             'precio_vineta', p_precio_vineta, 'codigo', v_cod), 'ADMIN_PANEL');
  RETURN json_build_object('id', v_id, 'repetido', false, 'avisados', coalesce(cardinality(v_gente), 0),
                           'presentacion_sugerida', v_sug, 'codigo_de_otro', v_otro);
END $$;

REVOKE EXECUTE ON FUNCTION public.reportar_error_producto(integer, text, text, bigint, text, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reportar_error_producto(integer, text, text, bigint, text, numeric, text) TO authenticated, service_role;

-- Al corregir una solicitud de código, el código se agrega solo.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.responder_error_producto(bigint,text,text)'::regprocedure);
  a constant text := $q$  SELECT nombre INTO v_nombre FROM public.products WHERE id = r.product_id;$q$;
BEGIN
  IF v_def LIKE '%codigo_escaneado%' THEN RAISE NOTICE 'responder_error_producto: ya aplicada'; RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'responder_error_producto: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, a, $q$  -- Solicitud de código confirmada: se agrega al producto (2026-12-15), salvo
  -- que mientras tanto ya lo tenga él u otro.
  IF p_estado = 'corregido' AND r.tipo = 'codigo' AND r.codigo_escaneado IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.producto_codigos c WHERE upper(c.codigo) = upper(r.codigo_escaneado))
     AND NOT EXISTS (SELECT 1 FROM public.products o WHERE upper(btrim(coalesce(o.codigo_barras, ''))) = upper(r.codigo_escaneado)) THEN
    INSERT INTO public.producto_codigos (product_id, codigo, origen, nota, creado_por)
    VALUES (r.product_id, upper(r.codigo_escaneado), 'portal',
            left('Reportado en la venta' || coalesce(' en ' || (SELECT b.name FROM public.branches b WHERE b.id = r.branch_id), ''), 120), v_emp);
  END IF;
  SELECT nombre INTO v_nombre FROM public.products WHERE id = r.product_id;$q$);
  EXECUTE v_def;
END $$;

-- La lista devuelve los datos nuevos.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.errores_producto_lista(text,integer,integer)'::regprocedure);
  a constant text := $q$'created_at', r.created_at, 'atendido_at', r.atendido_at,$q$;
BEGIN
  IF v_def LIKE '%codigo_escaneado%' THEN RAISE NOTICE 'errores_producto_lista: ya aplicada'; RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'errores_producto_lista: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, a, $q$'created_at', r.created_at, 'atendido_at', r.atendido_at,
            'motivo_precio', r.motivo_precio, 'precio_vineta', r.precio_vineta,
            'presentacion_sugerida', r.presentacion_sugerida, 'codigo_escaneado', r.codigo_escaneado,$q$);
  EXECUTE v_def;
END $$;
