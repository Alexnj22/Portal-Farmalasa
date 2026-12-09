SET lock_timeout = '5s';

-- La sesión del portal del Ministerio de Hacienda (admin.factura.gob.sv) que
-- usa `traer-compra-de-hacienda` para traer el JSON de una compra que llegó
-- sólo en PDF. Se guarda para reutilizarla (~24 h) y no iniciar sesión en cada
-- consulta: el usuario lo pidió así para no generar tráfico raro (2026-12-09).
-- Una sola fila. Sólo el servidor la lee y la escribe: es una credencial.
CREATE TABLE public.compras_mh_sesion (
    id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    usuario     text NOT NULL,
    nit         text NOT NULL,
    token       text NOT NULL,
    cookie      text,
    vence_at    timestamptz NOT NULL,
    obtenido_at timestamptz NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.compras_mh_sesion ENABLE ROW LEVEL SECURITY;
CREATE POLICY compras_mh_sesion_servidor ON public.compras_mh_sesion
    FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.compras_mh_sesion FROM anon, authenticated;
GRANT ALL ON public.compras_mh_sesion TO service_role;
