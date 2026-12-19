-- Revisión de 1e53a9925: las tres tablas nuevas de precios heredaron TRUNCATE
-- para anon y authenticated (el RLS no frena un TRUNCATE).
SET lock_timeout = '5s';
REVOKE TRUNCATE ON public.precios_config, public.precio_reglas_historial, public.precio_ajustes FROM anon, authenticated;