-- Los POS de tarjeta leídos de comprobantes. NO aplicar sin el sí del usuario. Va después de mig_pos_de_tarjeta.
-- El Promerica es el mismo aparato de los servicios, pero en el voucher de una
-- venta con tarjeta imprime otro número: aquí va ESE. La fila de los servicios
-- no cambia y no sale en la lista de cobro.
SET lock_timeout = '5s';
INSERT INTO public.caja_terminales_pos (terminal, branch_id, entidad, uso) VALUES
  ('00324926', 4,  'DAVIVIENDA', 'tarjeta'),  -- Salud 1
  ('50013531', 25, 'ATLANTIDA',  'tarjeta'),  -- Salud 2
  ('50013530', 28, 'ATLANTIDA',  'tarjeta'),  -- Salud 4
  ('60491001', 28, 'PROMERICA',  'tarjeta'),  -- Salud 4
  ('69843001', 29, 'PROMERICA',  'tarjeta'),  -- Salud 5
  ('60492001', 2,  'PROMERICA',  'tarjeta')   -- La Popular
ON CONFLICT (terminal) DO NOTHING;
-- Sin saber: el número de tarjeta del Promerica de Salud 1, 2 y 3. Se escribe al
-- cobrar y después se agrega en Mantenimiento.
