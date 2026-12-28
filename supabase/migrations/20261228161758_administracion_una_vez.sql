-- El cargo de apoyo se calcula una vez por persona, no una por cada cargo de la
-- tabla. La respuesta es la misma.
SET lock_timeout = '5s';
CREATE OR REPLACE FUNCTION public.empleado_es_de_administracion(p_employee_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.roles r
     WHERE r.name = ANY (public.cargos_de_administracion())
       AND r.id IN (SELECT unnest(ARRAY[e.role_id::bigint, e.secondary_role_id::bigint, public.cargo_de_apoyo_vigente(e.id)::bigint])
                      FROM public.employees e WHERE e.id = p_employee_id)
  );
$function$;
