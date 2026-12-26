-- «Consultas de existencia» recorría todas las solicitudes una vez por sucursal
-- para saber si una corrección de factor ya cubrió el descuadre: 241 MB leídos
-- por llamada con 8 filas que cumplen (2026-12-24). Con este índice sólo lee ésas.
SET lock_timeout = '5s';
CREATE INDEX IF NOT EXISTS approval_requests_correccion_factor_idx
  ON public.approval_requests (type, status) WHERE metadata ? 'correccion_de_factor';
