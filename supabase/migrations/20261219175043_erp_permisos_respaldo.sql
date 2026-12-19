-- Respaldo de los permisos de cada usuario del sistema de origen (2026-12-19,
-- aprobado por el usuario: «si. asi ante cualquier cosa los dejas igual.»). El
-- 1 de enero se quita el acceso; esto guarda lo necesario para dejar a cada
-- usuario exactamente como estaba. Lo escribe sólo la función
-- `respaldar-permisos-erp` (llave del servidor). Lo leen Gerente General (2) y
-- Talento Humano (11). NUNCA lleva claves, hashes ni el código express.
-- Historial de negocio: no se purga.
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.erp_permisos_respaldo (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tanda           uuid        NOT NULL,
  id_usuario_erp  integer     NOT NULL,
  nombre          text,
  usuario         text,
  administrador   boolean,
  precio          text,
  empleado_erp    jsonb,
  controles       jsonb       NOT NULL DEFAULT '[]',
  permisos        jsonb       NOT NULL DEFAULT '[]',
  leido_at        timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tanda, id_usuario_erp)
);
COMMENT ON TABLE public.erp_permisos_respaldo IS
  'Respaldo de permisos por usuario del sistema de origen, antes del 1 de enero. Sin claves ni códigos.';

ALTER TABLE public.erp_permisos_respaldo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_permisos_respaldo FROM anon;
CREATE POLICY erp_permisos_respaldo_select ON public.erp_permisos_respaldo
  FOR SELECT TO authenticated
  USING ((SELECT public.auth_employee_role_id()) IN (2, 11));
