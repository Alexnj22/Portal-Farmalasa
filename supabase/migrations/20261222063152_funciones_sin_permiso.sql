-- Seis funciones no piden ningún permiso y ninguna pantalla las usa: sólo el
-- servidor, un cron y otras funciones, que las siguen pudiendo usar.
-- Tres muestran créditos fiscales (dos, con su monto) y una, datos de proveedores.
-- PREPARADO, SIN APLICAR. Repetirlo no cambia nada.
SET lock_timeout = '5s';

REVOKE EXECUTE ON FUNCTION public.get_ccf_con_problema(date, date), public.get_ccf_repaso(text), public.get_ccf_alerts(),
  public.detectar_proveedores_duplicados(), public.recontar_docs_proveedor(bigint),
  public.refresh_primera_venta_producto() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ccf_con_problema(date, date), public.get_ccf_repaso(text), public.get_ccf_alerts(),
  public.detectar_proveedores_duplicados(), public.recontar_docs_proveedor(bigint),
  public.refresh_primera_venta_producto() TO service_role;
