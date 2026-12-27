-- Reportes sueltos que revisa sólo administración: un archivo en un bucket
-- privado y una página del portal que lo abre. Se suben desde la terminal;
-- nadie escribe aquí desde el navegador, por eso no hay policy de escritura.
SET lock_timeout = '5s';

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('reportes-privados', 'reportes-privados', false, 10485760, ARRAY['text/html'])
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.puede_ver_reportes_privados()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT coalesce(public.empleado_es_de_administracion(public.auth_employee_id()), false);
$$;

REVOKE EXECUTE ON FUNCTION public.puede_ver_reportes_privados() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puede_ver_reportes_privados() TO authenticated, service_role;

DROP POLICY IF EXISTS reportes_privados_select ON storage.objects;
CREATE POLICY reportes_privados_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'reportes-privados' AND (SELECT public.puede_ver_reportes_privados()));
