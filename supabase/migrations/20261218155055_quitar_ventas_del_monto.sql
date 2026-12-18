SET lock_timeout = '5s';

-- Sin uso desde que las pistas del corte las da `pistas_de_la_diferencia`
-- (la 3.0 quitó `ventasDelMonto` en 183ee0a69). Nadie la llama: ni el portal,
-- ni la app, ni otra función. Aprobado por el usuario: «si».
DROP FUNCTION IF EXISTS public.ventas_del_monto(bigint, date, numeric);
