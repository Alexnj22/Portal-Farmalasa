SET lock_timeout = '5s';

-- «Entregar al proveedor» (2026-12-11, usuario: «que esté ahí la opción de
-- entregar a proveedor (sólo en bodega) … se descartan, pero quedan pendiente
-- de conectar con la nota de crédito»). Bodega le devuelve producto al
-- proveedor y la nota llega hasta dos meses después. Mientras tanto el
-- producto no puede seguir en la existencia: se ofrecería en los traslados y
-- el conteo daría diferencia.
--
-- 1. Es un ajuste de inventario más (descarte, con su aprobación). La
--    solicitud lleva `metadata.entrega_proveedor` = {nit, nombre}.
-- 2. Al aprobarse y aplicarse, cada producto queda en `compra_entrega_proveedor`
--    «esperando_nota».
-- 3. Cuando llega la nota, el cruce lo encuentra por producto, lote y
--    unidades: el renglón queda «entregado», ligado a la nota, y no sale nada
--    (ya salió). La nota entra al libro igual. (Migración siguiente:
--    compra_entrega_proveedor_en_la_nota.)

CREATE TABLE IF NOT EXISTS public.compra_entrega_proveedor (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  approval_request_id uuid NOT NULL REFERENCES public.approval_requests(id),
  linea integer NOT NULL,
  emisor_nit text NOT NULL,
  emisor_nombre text,
  product_id integer NOT NULL,
  codigo_proveedor text,
  descripcion text,
  lote text,
  vence date,
  unidades numeric NOT NULL CHECK (unidades > 0),
  costo_unidad numeric,
  desde_vencidos boolean NOT NULL DEFAULT false,
  entregado_at timestamptz NOT NULL DEFAULT now(),
  entregado_por uuid REFERENCES public.employees(id),
  estado text NOT NULL DEFAULT 'esperando_nota' CHECK (estado IN ('esperando_nota', 'con_nota')),
  nota_credito_document_id bigint REFERENCES public.purchase_dte_documents(id),
  ligado_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (approval_request_id, linea),
  CHECK (estado = 'esperando_nota' OR nota_credito_document_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS compra_entrega_proveedor_nota_idx ON public.compra_entrega_proveedor (nota_credito_document_id);
CREATE INDEX IF NOT EXISTS compra_entrega_proveedor_espera_idx ON public.compra_entrega_proveedor (emisor_nit, product_id) WHERE estado = 'esperando_nota';

ALTER TABLE public.compra_entrega_proveedor ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS compra_entrega_proveedor_select ON public.compra_entrega_proveedor;
CREATE POLICY compra_entrega_proveedor_select ON public.compra_entrega_proveedor FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('cargar_compra', 'can_view'))
      OR (SELECT public.auth_has_module_permission('compras', 'can_view')));
-- Sin policy de escritura: la llena el disparador y la liga la nota (DEFINER).

-- ── La solicitud: sólo Bodega, y con su proveedor ───────────────────────────
CREATE OR REPLACE FUNCTION public.validar_entrega_proveedor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $function$
BEGIN
  IF NEW.type <> 'INVENTORY_DISCARD_REQUEST' OR NOT (NEW.metadata ? 'entrega_proveedor') THEN RETURN NEW; END IF;
  IF nullif(btrim(coalesce(NEW.metadata->'entrega_proveedor'->>'nit', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Falta el proveedor al que se entrega.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.erp_sucursal_map
                  WHERE es_bodega AND erp_sucursal_id = nullif(NEW.metadata->>'erp_sucursal_id', '')::integer) THEN
    RAISE EXCEPTION 'Sólo Bodega le entrega producto al proveedor.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_validar_entrega_proveedor ON public.approval_requests;
CREATE TRIGGER trg_validar_entrega_proveedor BEFORE INSERT ON public.approval_requests
  FOR EACH ROW WHEN (NEW.type = 'INVENTORY_DISCARD_REQUEST') EXECUTE FUNCTION public.validar_entrega_proveedor();

-- ── Aplicada: cada producto queda esperando su nota ─────────────────────────
-- Sale de `erp_aplicado.detalle`, que es lo que de verdad se descargó (con la
-- cantidad que decidió quien aprobó), no de lo que se pidió.
CREATE OR REPLACE FUNCTION public.compra_entrega_desde_ajuste()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_ep jsonb := NEW.metadata->'entrega_proveedor';
BEGIN
  INSERT INTO public.compra_entrega_proveedor (
    approval_request_id, linea, emisor_nit, emisor_nombre, product_id, codigo_proveedor, descripcion,
    lote, vence, unidades, costo_unidad, desde_vencidos, entregado_at, entregado_por)
  SELECT NEW.id, (d.ord - 1)::int, v_ep->>'nit', v_ep->>'nombre', (d.x->>'erp_product_id')::int,
         (SELECT a.codigo_proveedor FROM public.compra_producto_alias a
           WHERE a.emisor_nit = v_ep->>'nit' AND a.product_id = (d.x->>'erp_product_id')::int
           ORDER BY a.veces_usado DESC NULLS LAST, a.id LIMIT 1),
         d.x->>'descripcion', nullif(d.x->>'lote', ''),
         CASE WHEN d.x->>'vence' ~ '^\d{4}-\d{2}-\d{2}' THEN left(d.x->>'vence', 10)::date END,
         (d.x->>'cantidad')::numeric * coalesce(nullif(d.x->>'unidad', '')::numeric, 1),
         nullif(d.x->>'costo', '')::numeric / greatest(coalesce(nullif(d.x->>'unidad', '')::numeric, 1), 1),
         coalesce((NEW.metadata->>'origen_vencidos')::boolean, false),
         coalesce(nullif(NEW.metadata->'erp_aplicado'->>'at', '')::timestamptz, now()), NEW.employee_id
    FROM jsonb_array_elements(coalesce(NEW.metadata->'erp_aplicado'->'detalle', '[]'::jsonb)) WITH ORDINALITY d(x, ord)
   WHERE (d.x->>'cantidad')::numeric > 0
  ON CONFLICT (approval_request_id, linea) DO NOTHING;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.compra_entrega_desde_ajuste() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_compra_entrega_desde_ajuste ON public.approval_requests;
CREATE TRIGGER trg_compra_entrega_desde_ajuste AFTER UPDATE OF status ON public.approval_requests
  FOR EACH ROW WHEN (NEW.type = 'INVENTORY_DISCARD_REQUEST' AND NEW.status = 'APPROVED'
                     AND OLD.status IS DISTINCT FROM 'APPROVED' AND NEW.metadata ? 'entrega_proveedor')
  EXECUTE FUNCTION public.compra_entrega_desde_ajuste();

-- ── Proveedores a quien se le puede entregar ────────────────────────────────
CREATE OR REPLACE FUNCTION public.proveedores_para_entrega()
RETURNS json
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
  SELECT coalesce(json_agg(json_build_object('nit', p.nit, 'nombre', p.nombre) ORDER BY p.nombre), '[]'::json)
    FROM (SELECT DISTINCT ON (d.emisor_nit) d.emisor_nit AS nit, d.emisor_nombre AS nombre
            FROM public.purchase_dte_documents d
           WHERE d.created_at > now() - interval '2 years' AND d.emisor_nit IS NOT NULL AND d.emisor_nombre IS NOT NULL
           ORDER BY d.emisor_nit, d.created_at DESC) p;
$function$;
REVOKE EXECUTE ON FUNCTION public.proveedores_para_entrega() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.proveedores_para_entrega() TO authenticated, service_role;

-- ── Lo entregado que espera nota (Cargar compra → Productos erróneos) ───────
CREATE OR REPLACE FUNCTION public.get_compra_entregas_pendientes()
RETURNS json
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
BEGIN
  IF NOT ((SELECT public.auth_has_module_permission('cargar_compra', 'can_view'))
       OR (SELECT public.auth_has_module_permission('compras', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
             'id', en.id, 'proveedor', en.emisor_nombre, 'emisor_nit', en.emisor_nit, 'descripcion', en.descripcion,
             'lote', en.lote, 'vence', en.vence, 'unidades', en.unidades, 'costo_unidad', en.costo_unidad,
             'entregado_at', en.entregado_at, 'entregado_por', en.entregado_por,
             'dias', (current_date - (en.entregado_at AT TIME ZONE 'America/El_Salvador')::date),
             'solicitud', en.approval_request_id) ORDER BY en.entregado_at), '[]'::json)
      FROM public.compra_entrega_proveedor en
     WHERE en.estado = 'esperando_nota'
  );
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.get_compra_entregas_pendientes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_compra_entregas_pendientes() TO authenticated, service_role;
