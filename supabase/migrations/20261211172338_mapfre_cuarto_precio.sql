-- Mapfre se factura con el 4.º precio, el de clínica (MEMO REF-028-10-2025,
-- punto 1: «Todo asegurado MAPFRE será categorizado en el sistema con el 4to
-- precio o precio de clínica»). Aprobado por el usuario el 2026-12-11. Hasta hoy
-- le tocaba 'vip' (Preferente), como a toda ficha. Se reconoce por el NIT de la
-- aseguradora, que no cambia entre entornos (el id sí). Partido de la definición viva.
SET lock_timeout = '5s';
CREATE OR REPLACE FUNCTION public.lista_de_precio_del_cliente(p_customer bigint)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_m json;
  v_emp boolean;
BEGIN
  -- Cliente frecuente o sin ficha: Público, el 2.º precio (usuario, 2026-11-16).
  IF public.cliente_es_generico(p_customer) THEN RETURN 'descuento_1'; END IF;
  -- Convenio con Mapfre: el 4.º precio, el de clínica (memo REF-028-10-2025).
  IF EXISTS (SELECT 1 FROM public.customers c
              WHERE c.id = p_customer AND regexp_replace(coalesce(c.nit, ''), '\D', '', 'g') = '06141607150015') THEN
    RETURN 'clinica';
  END IF;
  v_m := public.mayorista_de(p_customer);
  v_emp := public.cliente_es_empleado(p_customer);
  IF v_m->>'estado' = 'aprobado' THEN
    RETURN CASE WHEN v_m->>'precio' = 'mayoreo_plus' OR v_emp THEN 'mayoreo' ELSE 'clinica' END;
  END IF;
  IF v_emp THEN RETURN 'mayoreo'; END IF;
  -- Todo cliente con ficha: Preferente (antes, sólo con cuenta en Puntos).
  RETURN 'vip';
END $function$;
