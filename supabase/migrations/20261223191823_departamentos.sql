SET lock_timeout = '5s';

-- Los departamentos de la empresa, ligados al CARGO y no a la persona.
-- OJO: employees.department es otra cosa (el departamento del domicilio).
CREATE TABLE IF NOT EXISTS public.departamentos (
  id            smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nombre        text NOT NULL UNIQUE CHECK (btrim(nombre) <> ''),
  cargo_jefe_id bigint REFERENCES public.roles(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_departamentos_cargo_jefe ON public.departamentos (cargo_jefe_id);
ALTER TABLE public.departamentos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.departamentos FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.departamentos TO authenticated;
GRANT ALL ON public.departamentos TO service_role;

DROP POLICY IF EXISTS departamentos_leer ON public.departamentos;
CREATE POLICY departamentos_leer ON public.departamentos FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS departamentos_crear ON public.departamentos;
CREATE POLICY departamentos_crear ON public.departamentos FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.auth_can_edit_any(ARRAY['roles', 'permissions'])));
DROP POLICY IF EXISTS departamentos_editar ON public.departamentos;
CREATE POLICY departamentos_editar ON public.departamentos FOR UPDATE TO authenticated
  USING ((SELECT public.auth_can_edit_any(ARRAY['roles', 'permissions'])))
  WITH CHECK ((SELECT public.auth_can_edit_any(ARRAY['roles', 'permissions'])));
DROP POLICY IF EXISTS departamentos_borrar ON public.departamentos;
CREATE POLICY departamentos_borrar ON public.departamentos FOR DELETE TO authenticated
  USING ((SELECT public.auth_can_edit_any(ARRAY['roles', 'permissions'])));
DROP POLICY IF EXISTS bloqueo_global ON public.departamentos;
CREATE POLICY bloqueo_global ON public.departamentos AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));

ALTER TABLE public.roles ADD COLUMN IF NOT EXISTS departamento_id smallint REFERENCES public.departamentos(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_roles_departamento ON public.roles (departamento_id);

-- Por NOMBRE: los números de cargo no son los mismos en pruebas y en producción.
WITH d(nombre, jefe) AS (VALUES
  ('Médico y Enfermería',                          'Supervisor del Departamento Medico y Enfermería'),
  ('Mantenimiento y Servicios Generales',          'Tecnico de Mantenimiento y Servicios Generales'),
  ('Relaciones Públicas y Comunicaciones',         'Diseñador/a Gráfico/a'),
  ('Regencia y Referente de Farmacovigilancia',    'Administrador'),
  ('Ventas',                                       'Supervisor/a de Ventas'),
  ('Compras y Logística',                          'Jefe/a de Compras y Logistica'),
  ('Talento Humano',                               'Jefe/a de Talento Humano'))
INSERT INTO public.departamentos (nombre, cargo_jefe_id)
SELECT d.nombre, r.id FROM d LEFT JOIN public.roles r ON r.name = d.jefe
ON CONFLICT (nombre) DO NOTHING;

WITH c(cargo, depto) AS (VALUES
  ('Supervisor del Departamento Medico y Enfermería', 'Médico y Enfermería'),
  ('Regente de Enfermeria',                           'Médico y Enfermería'),
  ('Medico Consultante',                              'Médico y Enfermería'),
  ('Tecnico de Mantenimiento y Servicios Generales',  'Mantenimiento y Servicios Generales'),
  ('Auxiliar de Servicios Generales',                 'Mantenimiento y Servicios Generales'),
  ('Diseñador/a Gráfico/a',                           'Relaciones Públicas y Comunicaciones'),
  ('Regente',                                         'Regencia y Referente de Farmacovigilancia'),
  ('Referente de Farmacovigilancia',                  'Regencia y Referente de Farmacovigilancia'),
  ('Supervisor/a de Ventas',                          'Ventas'),
  ('Jefe/a de Sala',                                  'Ventas'),
  ('Subjefe/a de Sala',                               'Ventas'),
  ('Dependiente de Farmacia',                         'Ventas'),
  ('Agente de Atencion de Canales Digitales',         'Ventas'),
  ('Asistente de Mayoreo',                            'Ventas'),
  ('Repartidor de Mayoreo',                           'Ventas'),
  ('Jefe/a de Compras y Logistica',                   'Compras y Logística'),
  ('Asistente de Logistica',                          'Compras y Logística'),
  ('Auxiliar de Bodega',                              'Compras y Logística'),
  ('Motorista',                                       'Compras y Logística'),
  ('Jefe/a de Talento Humano',                        'Talento Humano'))
UPDATE public.roles r SET departamento_id = d.id
  FROM c JOIN public.departamentos d ON d.nombre = c.depto
 WHERE r.name = c.cargo AND r.departamento_id IS NULL;

NOTIFY pgrst, 'reload schema';
