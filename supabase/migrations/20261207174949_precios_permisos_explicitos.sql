-- Los permisos de las tablas de precios, escritos (2026-12-07). En producción
-- llegaron por los privilegios por defecto del esquema; el entorno de pruebas,
-- que repite la historia con otro dueño, las creó SIN ellos y la función
-- `precios-catalogo` respondía «permission denied for table precio_reglas».
-- En producción no cambia nada. Quién ve qué lo sigue decidiendo el RLS.
SET lock_timeout = '5s';
GRANT SELECT, INSERT, UPDATE, DELETE ON public.precio_reglas, public.precio_cambios, public.sistema_unico TO service_role;
GRANT SELECT ON public.precio_reglas, public.precio_cambios, public.sistema_unico TO authenticated;
