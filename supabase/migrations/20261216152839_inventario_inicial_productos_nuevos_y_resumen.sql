SET lock_timeout = '5s';

-- Inventario inicial: qué productos se crearon desde el conteo, y el resumen
-- de lo contado (2026-12-16).

-- Un producto se crea una vez, así que pertenece a un solo inventario. La marca
-- es del producto, no de la línea: anular o corregir una línea no la toca.
CREATE TABLE IF NOT EXISTS public.inventario_inicial_productos_nuevos (
  product_id integer PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  inventario_id bigint NOT NULL REFERENCES public.inventario_inicial(id) ON DELETE CASCADE,
  creado_por uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventario_inicial_productos_nuevos_inv_idx ON public.inventario_inicial_productos_nuevos (inventario_id);
ALTER TABLE public.inventario_inicial_productos_nuevos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventario_inicial_productos_nuevos_select ON public.inventario_inicial_productos_nuevos;
CREATE POLICY inventario_inicial_productos_nuevos_select ON public.inventario_inicial_productos_nuevos FOR SELECT TO authenticated
  USING ((SELECT inventario_inicial_dirige()) OR inventario_id IN (SELECT inventario_inicial_mios()));
REVOKE ALL ON public.inventario_inicial_productos_nuevos FROM anon, authenticated;
GRANT SELECT ON public.inventario_inicial_productos_nuevos TO authenticated;

-- La prueba de que es nuevo es el alta del portal (`producto_alta_portal`), hecha
-- después de abrir el inventario: de ahí salen quién y cuándo. Se puede repetir.
CREATE OR REPLACE FUNCTION public.inventario_inicial_producto_creado(p_id bigint, p_product_id integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_inv inventario_inicial; v_alta producto_alta_portal; v_de bigint;
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT inventario_id INTO v_de FROM inventario_inicial_productos_nuevos WHERE product_id = p_product_id;
  IF v_de = p_id THEN RETURN; END IF;
  IF v_de IS NOT NULL THEN RAISE EXCEPTION 'PRODUCTO_DE_OTRO_INVENTARIO'; END IF;
  SELECT * INTO v_inv FROM inventario_inicial WHERE id = p_id FOR KEY SHARE;
  IF v_inv.estado IS DISTINCT FROM 'ABIERTO' THEN RAISE EXCEPTION 'INVENTARIO_CERRADO'; END IF;
  SELECT * INTO v_alta FROM producto_alta_portal
   WHERE erp_product_id = p_product_id AND estado IN ('creado', 'sin_verificar') AND created_at >= v_inv.created_at
   ORDER BY id DESC LIMIT 1;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM products WHERE id = p_product_id) THEN RAISE EXCEPTION 'PRODUCTO_NO_ES_NUEVO'; END IF;
  INSERT INTO inventario_inicial_productos_nuevos (product_id, inventario_id, creado_por, created_at)
  VALUES (p_product_id, p_id, v_alta.creado_por, v_alta.created_at) ON CONFLICT (product_id) DO NOTHING;
  IF FOUND THEN
    INSERT INTO audit_logs (user_id, action, target_id, details, source)
    VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_PRODUCTO_NUEVO', p_id::text, jsonb_build_object('product_id', p_product_id), 'ADMIN_PANEL');
  END IF;
END $function$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_producto_creado(bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_producto_creado(bigint, integer) TO authenticated, service_role;

-- Lo contado en una sola respuesta. Va con los permisos de quien la llama (RLS).
-- Los faltantes son los MISMOS de `inventario_inicial_cerrar`: se mueven juntas.
CREATE OR REPLACE FUNCTION public.inventario_inicial_resumen(p_id bigint)
 RETURNS json
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT json_build_object(
    'lineas', count(*), 'productos', count(DISTINCT x.product_id), 'unidades', coalesce(sum(x.cantidad * x.factor), 0),
    'sin_producto', count(*) FILTER (WHERE x.falta = 'sin_producto'),
    'sin_lote', count(*) FILTER (WHERE x.falta = 'sin_lote'),
    'sin_vence', count(*) FILTER (WHERE x.falta = 'sin_vence'),
    'vencidas', count(*) FILTER (WHERE x.vence < date_trunc('month', now() AT TIME ZONE 'America/El_Salvador')::date),
    'nuevos', (SELECT count(*) FROM inventario_inicial_productos_nuevos n WHERE n.inventario_id = p_id))
  FROM (
    SELECT l.product_id, l.cantidad, l.factor, l.vence,
           CASE WHEN l.product_id IS NULL THEN 'sin_producto'
                WHEN coalesce(p.regulado, false) AND (l.lote IS NULL OR conteo_lote_es_generico(l.lote)) THEN 'sin_lote'
                WHEN (coalesce(p.regulado, false) OR coalesce(p.perecedero, false)) AND l.vence IS NULL THEN 'sin_vence' END falta
      FROM inventario_inicial_lineas l LEFT JOIN products p ON p.id = l.product_id
     WHERE l.inventario_id = p_id AND l.anulada_at IS NULL
  ) x;
$function$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_resumen(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_resumen(bigint) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';