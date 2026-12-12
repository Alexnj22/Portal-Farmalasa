SET lock_timeout = '5s';
-- Ola de la venta (18), con Integración (2026-12-12): un permiso que QUITA no
-- se le da a una cuenta de pruebas. `preventa_solo_mostrador` saca de
-- /preventa y encierra en /mostrador; el disparador que le da TODO a las
-- cuentas de pruebas (cargo 33, QA) se la dio sola, y con ella las pruebas
-- contra /preventa en producción quedaban encerradas. La lista de permisos
-- restrictivos vive en una tabla: el disparador la salta y no se fuerza a
-- «todo encendido» en una cuenta de pruebas.
CREATE TABLE IF NOT EXISTS public.permisos_restrictivos (
  module_key text PRIMARY KEY,
  motivo     text NOT NULL CHECK (length(btrim(motivo)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.permisos_restrictivos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS permisos_restrictivos_select ON public.permisos_restrictivos;
CREATE POLICY permisos_restrictivos_select ON public.permisos_restrictivos FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.permisos_restrictivos FROM anon;
COMMENT ON TABLE public.permisos_restrictivos IS
  'Permisos que QUITAN algo a quien los tiene. Las cuentas de pruebas no los reciben (dar_todo_a_las_cuentas_de_pruebas, una_cuenta_de_pruebas_lo_tiene_todo y el script diario del entorno de pruebas).';
INSERT INTO public.permisos_restrictivos (module_key, motivo)
VALUES ('preventa_solo_mostrador', 'Quita la Preventa: quien la tiene vende sólo desde /mostrador.')
ON CONFLICT (module_key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.dar_todo_a_las_cuentas_de_pruebas()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  -- Sin esta guarda, la fila que escribe el propio disparador lo vuelve a
  -- disparar. No es un bucle infinito —la segunda vuelta no inserta nada por el
  -- ON CONFLICT— pero es trabajo por cada permiso que se toca en el portal.
  IF EXISTS (SELECT 1 FROM public.roles r
              WHERE r.id = NEW.role_id AND r.es_cuenta_de_pruebas) THEN
    RETURN NULL;
  END IF;
  -- Un permiso que quita algo no se le da a una cuenta de pruebas.
  IF EXISTS (SELECT 1 FROM public.permisos_restrictivos x WHERE x.module_key = NEW.module_key) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve, scope)
  SELECT r.id, NEW.module_key, true, true, true, 'ALL'
    FROM public.roles r
   WHERE r.es_cuenta_de_pruebas
  ON CONFLICT (role_id, module_key) DO NOTHING;

  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.una_cuenta_de_pruebas_lo_tiene_todo()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.roles r
              WHERE r.id = NEW.role_id AND r.es_cuenta_de_pruebas)
     AND NOT EXISTS (SELECT 1 FROM public.permisos_restrictivos x WHERE x.module_key = NEW.module_key) THEN
    NEW.can_view    := true;
    NEW.can_edit    := true;
    NEW.can_approve := true;
    NEW.scope       := 'ALL';
  END IF;
  RETURN NEW;
END;
$function$;

DELETE FROM public.role_permissions rp
 USING public.roles r
 WHERE r.id = rp.role_id AND r.es_cuenta_de_pruebas
   AND rp.module_key IN (SELECT module_key FROM public.permisos_restrictivos);
