-- El código de cada envío a Hacienda, escrito ANTES de mandarlo.
--
-- Si la respuesta se pierde, Hacienda pudo haber sellado y el sistema de ventas
-- no se entera; el reintento vuelve como 004 («ya existe»). Pasó en 8 facturas
-- el 18-sep. Con el código se le puede preguntar a Hacienda qué pasó.
--
-- Tabla aparte de `dte_mh_intentos`: ahí el último renglón sin sello de cada
-- factura se lee como un rechazo (dte_rechazos_vigentes, fichas_para_corregir_dte,
-- get_invoice_observations, avisar_rechazos_sin_arreglo, solventado_interno_aplica).
--
-- Abierto = `respondido_at IS NULL`. No se purga: es rastro fiscal y son unas
-- 100 filas al mes.
-- La llave a sales_invoices frena un instante sus escrituras: si sale «lock timeout», reintentar.
SET lock_timeout = '5s';

CREATE TABLE public.dte_envios (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id        bigint NOT NULL REFERENCES public.sales_invoices(id) ON DELETE CASCADE,
  bolsa             text   NOT NULL CHECK (bolsa IN ('sin_sello', 'anuladas')),
  codigo_generacion text,
  tipo_dte          text,
  respondido_at     timestamptz,
  sello             text,
  codigo_msg        text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dte_envios_invoice_idx  ON public.dte_envios (invoice_id, created_at DESC);
CREATE INDEX dte_envios_abiertos_idx ON public.dte_envios (created_at) WHERE respondido_at IS NULL;

ALTER TABLE public.dte_envios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dte_envios FROM anon, authenticated;
GRANT SELECT ON public.dte_envios TO authenticated;
GRANT ALL ON public.dte_envios TO service_role;
CREATE POLICY dte_envios_read ON public.dte_envios FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('facturacion', 'can_view')));
CREATE POLICY bloqueo_global ON public.dte_envios AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));
