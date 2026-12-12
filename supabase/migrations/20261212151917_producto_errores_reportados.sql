SET lock_timeout = '5s';
-- Ola de la venta (12, usuario 2026-12-11): «reportar error» de un producto
-- (foto, precio, presentación, nombre…) desde la venta. Le llega a TODA
-- Bodega —los cargos Jefe/a de Compras y Logística (12), Asistente de
-- Logística (14) y Auxiliar de Bodega (15)— y a los 4 de administración (2, 3,
-- 11, 13). Deciden los cargos, nunca nombres. Lo atiende cualquiera de ellos
-- y quien lo reportó recibe la respuesta. La tabla se escribe sólo por funciones.

CREATE TABLE IF NOT EXISTS public.producto_errores_reportados (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id    integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  branch_id     bigint REFERENCES public.branches(id) ON DELETE SET NULL,
  reportado_por uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  tipo          text NOT NULL CHECK (tipo IN ('foto', 'precio', 'presentacion', 'nombre', 'codigo', 'categoria', 'otro')),
  detalle       text NOT NULL CHECK (btrim(detalle) <> '' AND length(detalle) <= 500),
  estado        text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'corregido', 'descartado')),
  respuesta     text CHECK (respuesta IS NULL OR length(respuesta) <= 500),
  atendido_por  uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  atendido_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS producto_errores_product_idx ON public.producto_errores_reportados (product_id);
CREATE INDEX IF NOT EXISTS producto_errores_branch_idx ON public.producto_errores_reportados (branch_id);
CREATE INDEX IF NOT EXISTS producto_errores_reportado_por_idx ON public.producto_errores_reportados (reportado_por);
CREATE INDEX IF NOT EXISTS producto_errores_atendido_por_idx ON public.producto_errores_reportados (atendido_por);
CREATE INDEX IF NOT EXISTS producto_errores_pendientes_idx ON public.producto_errores_reportados (created_at) WHERE estado = 'pendiente';
DROP TRIGGER IF EXISTS producto_errores_updated_at ON public.producto_errores_reportados;
CREATE TRIGGER producto_errores_updated_at BEFORE UPDATE ON public.producto_errores_reportados
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
COMMENT ON TABLE public.producto_errores_reportados IS
  'Ola de la venta (12): errores de un producto reportados desde la venta. Los atiende Bodega (cargos 12, 14, 15) o administración (2, 3, 11, 13). Se escribe sólo por funciones.';

CREATE OR REPLACE FUNCTION public.producto_error_atiende(p_employee uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  SELECT EXISTS (SELECT 1 FROM public.employees e
                  WHERE e.id = p_employee AND e.status = 'ACTIVO'
                    AND (e.role_id IN (12, 14, 15, 2, 3, 11, 13) OR e.secondary_role_id IN (12, 14, 15)));
$f$;

ALTER TABLE public.producto_errores_reportados ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS producto_errores_select ON public.producto_errores_reportados;
CREATE POLICY producto_errores_select ON public.producto_errores_reportados FOR SELECT TO authenticated
  USING (reportado_por = (SELECT public.auth_employee_id()) OR (SELECT public.producto_error_atiende(public.auth_employee_id())));

CREATE OR REPLACE FUNCTION public.reportar_error_producto(p_product integer, p_tipo text, p_detalle text, p_branch bigint DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE
  v_emp uuid := public.auth_employee_id(); e public.employees; p public.products; v_id bigint; v_gente uuid[]; v_suc text;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = v_emp AND status = 'ACTIVO';
  IF e.id IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM public.products WHERE id = p_product;
  IF p.id IS NULL THEN RAISE EXCEPTION 'Ese producto no existe.'; END IF;
  IF p_tipo IS NULL OR p_tipo NOT IN ('foto', 'precio', 'presentacion', 'nombre', 'codigo', 'categoria', 'otro') THEN
    RAISE EXCEPTION 'Elige qué está mal.';
  END IF;
  IF nullif(btrim(coalesce(p_detalle, '')), '') IS NULL THEN RAISE EXCEPTION 'Escribe qué está mal.'; END IF;
  -- Un mismo reporte abierto no se repite: se suma al que ya está.
  SELECT id INTO v_id FROM public.producto_errores_reportados
   WHERE product_id = p_product AND tipo = p_tipo AND estado = 'pendiente' AND reportado_por = v_emp LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN json_build_object('id', v_id, 'repetido', true, 'avisados', 0); END IF;

  INSERT INTO public.producto_errores_reportados (product_id, branch_id, reportado_por, tipo, detalle)
  VALUES (p_product, coalesce(p_branch, e.branch_id), v_emp, p_tipo, left(btrim(p_detalle), 500))
  RETURNING id INTO v_id;

  SELECT name INTO v_suc FROM public.branches WHERE id = coalesce(p_branch, e.branch_id);
  SELECT array_agg(x.id) INTO v_gente FROM public.employees x
   WHERE x.status = 'ACTIVO' AND (x.tipo_ficha IS NULL OR x.tipo_ficha = 'empleado')
     AND (x.role_id IN (12, 14, 15, 2, 3, 11, 13) OR x.secondary_role_id IN (12, 14, 15));
  IF v_gente IS NOT NULL THEN
    PERFORM public.notify_employees(v_gente, 'PRODUCTO_ERROR_REPORTADO', 'Error en un producto',
      p.nombre || ': ' || CASE p_tipo WHEN 'foto' THEN 'la foto' WHEN 'precio' THEN 'el precio'
                                       WHEN 'presentacion' THEN 'la presentación' WHEN 'nombre' THEN 'el nombre'
                                       WHEN 'codigo' THEN 'el código' WHEN 'categoria' THEN 'la categoría' ELSE 'otro dato' END
        || '. ' || rtrim(left(btrim(p_detalle), 160), '. ') || '.'
        || ' Lo reporta ' || coalesce(e.nombre_corto, e.name) || coalesce(' en ' || v_suc, '') || '.',
      NULL, jsonb_build_object('reporte_id', v_id, 'product_id', p_product), false, coalesce(p_branch, e.branch_id)::int);
  END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'PRODUCTO_ERROR_REPORTADO', v_id::text,
          jsonb_build_object('product_id', p_product, 'tipo', p_tipo, 'detalle', p_detalle), 'ADMIN_PANEL');
  RETURN json_build_object('id', v_id, 'repetido', false, 'avisados', coalesce(cardinality(v_gente), 0));
END $f$;

CREATE OR REPLACE FUNCTION public.responder_error_producto(p_id bigint, p_estado text, p_respuesta text DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id(); r public.producto_errores_reportados; v_nombre text;
BEGIN
  IF v_emp IS NULL OR NOT public.producto_error_atiende(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_estado NOT IN ('corregido', 'descartado') THEN RAISE EXCEPTION 'El reporte se corrige o se descarta.'; END IF;
  IF p_estado = 'descartado' AND nullif(btrim(coalesce(p_respuesta, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Escribe por qué se descarta.';
  END IF;
  SELECT * INTO r FROM public.producto_errores_reportados WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ese reporte no existe.'; END IF;
  IF r.estado <> 'pendiente' THEN RAISE EXCEPTION 'Ese reporte ya está %.', r.estado; END IF;
  UPDATE public.producto_errores_reportados
     SET estado = p_estado, respuesta = nullif(left(btrim(coalesce(p_respuesta, '')), 500), ''),
         atendido_por = v_emp, atendido_at = now()
   WHERE id = p_id;
  SELECT nombre INTO v_nombre FROM public.products WHERE id = r.product_id;
  PERFORM public.notify_employees(ARRAY[r.reportado_por], 'PRODUCTO_ERROR_RESPUESTA', 'Error en un producto',
    coalesce(v_nombre, 'El producto') || CASE p_estado WHEN 'corregido' THEN ': ya se corrigió.' ELSE ': no se cambió.' END
      || coalesce(' ' || nullif(btrim(coalesce(p_respuesta, '')), ''), ''),
    NULL, jsonb_build_object('reporte_id', p_id, 'estado', p_estado), false, r.branch_id::int);
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'PRODUCTO_ERROR_' || upper(p_estado), p_id::text, jsonb_build_object('respuesta', p_respuesta), 'ADMIN_PANEL');
  RETURN json_build_object('id', p_id, 'estado', p_estado);
END $f$;

-- Quien atiende ve todos; los demás, los suyos.
CREATE OR REPLACE FUNCTION public.errores_producto_lista(p_estado text DEFAULT 'pendiente', p_product integer DEFAULT NULL, p_dias integer DEFAULT 60)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id(); v_todos boolean;
BEGIN
  IF v_emp IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  v_todos := public.producto_error_atiende(v_emp);
  RETURN (SELECT coalesce(json_agg(json_build_object(
            'id', r.id, 'product_id', r.product_id, 'producto', p.nombre, 'tipo', r.tipo, 'detalle', r.detalle,
            'estado', r.estado, 'respuesta', r.respuesta, 'branch_id', r.branch_id, 'sucursal', b.name,
            'created_at', r.created_at, 'atendido_at', r.atendido_at,
            'reportado_por', json_build_object('id', er.id, 'nombre', coalesce(er.nombre_corto, er.name)),
            'atendido_por', CASE WHEN ea.id IS NOT NULL THEN json_build_object('id', ea.id, 'nombre', coalesce(ea.nombre_corto, ea.name)) END)
            ORDER BY r.created_at DESC), '[]'::json)
            FROM public.producto_errores_reportados r
            JOIN public.products p ON p.id = r.product_id
            JOIN public.employees er ON er.id = r.reportado_por
            LEFT JOIN public.employees ea ON ea.id = r.atendido_por
            LEFT JOIN public.branches b ON b.id = r.branch_id
           WHERE (v_todos OR r.reportado_por = v_emp)
             AND (p_estado IS NULL OR r.estado = p_estado)
             AND (p_product IS NULL OR r.product_id = p_product)
             AND r.created_at >= now() - make_interval(days => greatest(coalesce(p_dias, 60), 1)));
END $f$;

REVOKE EXECUTE ON FUNCTION public.producto_error_atiende(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.reportar_error_producto(integer, text, text, bigint) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.responder_error_producto(bigint, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.errores_producto_lista(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.producto_error_atiende(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reportar_error_producto(integer, text, text, bigint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.responder_error_producto(bigint, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.errores_producto_lista(text, integer, integer) TO authenticated, service_role;
REVOKE ALL ON public.producto_errores_reportados FROM anon;
