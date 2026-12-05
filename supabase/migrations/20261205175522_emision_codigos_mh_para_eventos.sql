-- Los códigos que Hacienda asignó a cada establecimiento y punto de venta.
-- En DTE 2.0 los DOCUMENTOS ya no los llevan (codEstable/codPuntoVenta los
-- asigna el contribuyente), pero los EVENTOS sí: invalidación v3 y
-- contingencia v4 exigen `codEstableMH` y `codPuntoVentaMH` de 4 caracteres.
-- Nullable: sin ellos el portal emite, pero no invalida ni avisa contingencia.
-- Probada en el entorno de pruebas el 2026-12-05.
SET lock_timeout = '5s';
ALTER TABLE public.emision_establecimientos
  ADD COLUMN cod_estable_mh text CHECK (cod_estable_mh IS NULL OR length(cod_estable_mh) = 4);
ALTER TABLE public.emision_puntos_venta
  ADD COLUMN cod_punto_venta_mh text CHECK (cod_punto_venta_mh IS NULL OR length(cod_punto_venta_mh) = 4);
