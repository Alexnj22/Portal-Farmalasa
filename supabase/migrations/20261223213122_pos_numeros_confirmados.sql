-- Los POS de tarjeta de Salud 3, confirmados por el usuario. Va después de mig_pos_de_tarjeta.
-- El Promerica es el mismo aparato de los servicios, pero en el voucher de una
-- venta con tarjeta imprime otro número: aquí va ESE. La fila de los servicios
-- no cambia y no sale en la lista de cobro.
SET lock_timeout = '5s';
INSERT INTO public.caja_terminales_pos (terminal, branch_id, entidad, uso) VALUES
  ('00306603', 27, 'DAVIVIENDA', 'tarjeta'),  -- Salud 3
  ('40099806', 27, 'N1CO',       'tarjeta')  -- Salud 3
ON CONFLICT (terminal) DO NOTHING;
