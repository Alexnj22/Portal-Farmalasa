SET lock_timeout = '5s';
-- Ola de la venta (16), decisión del usuario vía Integración (2026-12-12):
-- «aun que no esten aprobadas enseñalas ahorita. si no esta aprobada, que lo
-- diga». La descripción sale también en borrador, con su `estado` para que la
-- pantalla lo diga. Las rechazadas siguen sin salir.
CREATE OR REPLACE FUNCTION public.descripciones_de_productos(p_productos integer[])
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(json_agg(json_build_object('product_id', x.id, 'principio', x.clave, 'texto', d.texto, 'estado', d.estado) ORDER BY x.id), '[]'::json)
    FROM (SELECT DISTINCT u.id, public.principio_clave(u.id) AS clave
            FROM unnest(p_productos[1:200]) u(id) WHERE u.id > 0) x
    JOIN public.principio_descripciones d ON d.clave = x.clave AND d.estado IN ('aprobada', 'borrador')
   WHERE auth.uid() IS NOT NULL;
$function$;
