SET lock_timeout = '5s';

-- Respaldo de la existencia de una sucursal, lote por lote (2026-12-01).
-- Nace para aplicar el conteo total de Bodega por fases: se toma la foto antes
-- de aprobar, y cada fase se verifica contra ella (foto + lo que el ajuste dijo
-- que movía = lo que el sistema dice después). Si un producto falla, el
-- movimiento al revés sale de acá. Es historia de negocio: no se purga.
CREATE TABLE public.respaldo_existencia (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  etiqueta text NOT NULL,
  erp_sucursal_id smallint NOT NULL,
  is_vencidos boolean NOT NULL,
  erp_product_id integer NOT NULL,
  presentacion text,
  detalle text,
  lote text,
  fecha_vencimiento date,
  cantidad integer NOT NULL,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX respaldo_existencia_etiqueta_producto_idx ON public.respaldo_existencia (etiqueta, erp_product_id);

ALTER TABLE public.respaldo_existencia ENABLE ROW LEVEL SECURITY;
CREATE POLICY respaldo_existencia_select ON public.respaldo_existencia
  FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('conteo_inventario', 'can_view')));
-- Sin policies de escritura: la foto la toma una función DEFINER.
REVOKE ALL ON public.respaldo_existencia FROM anon;

CREATE OR REPLACE FUNCTION public.respaldar_existencia(p_erp_sucursal_id smallint, p_etiqueta text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE n int;
BEGIN
  IF coalesce(btrim(p_etiqueta), '') = '' THEN RAISE EXCEPTION 'FALTA_ETIQUETA'; END IF;
  IF EXISTS (SELECT 1 FROM public.respaldo_existencia WHERE etiqueta = p_etiqueta) THEN
    RAISE EXCEPTION 'ETIQUETA_YA_USADA';
  END IF;
  INSERT INTO public.respaldo_existencia
    (etiqueta, erp_sucursal_id, is_vencidos, erp_product_id, presentacion, detalle, lote, fecha_vencimiento, cantidad, synced_at)
  SELECT p_etiqueta, i.erp_sucursal_id, i.is_vencidos, i.erp_product_id, i.presentacion, i.detalle, i.lote,
         i.fecha_vencimiento, i.cantidad, i.synced_at
  FROM public.inventory i
  WHERE i.erp_sucursal_id = p_erp_sucursal_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.respaldar_existencia(smallint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.respaldar_existencia(smallint, text) TO service_role;
