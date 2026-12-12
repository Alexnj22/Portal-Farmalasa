SET lock_timeout = '5s';
-- Ola de la venta (10), hallazgo de Integración en el entorno de pruebas
-- (2026-12-12): «Mismo principio activo y dosis» ofrecía BEPROSYNT 50MG para
-- BEPROSYNT 250MG. La función sí compara la dosis, pero el principio activo
-- del de 50 está mal cargado («BECLOMETASONA DIPROPIONATO 250 mcg»). Segunda
-- llave: si los dos NOMBRES dicen una dosis en mg o mcg y no es la misma, no
-- es una alternativa. Sólo con una molécula: en las combinaciones el nombre
-- escribe las dosis de muchas formas («400-57MG», «400MG/57MG»).

-- La primera dosis en mg o mcg que dice el nombre, en mcg. NULL si no dice.
CREATE OR REPLACE FUNCTION public.dosis_del_nombre(p_nombre text)
 RETURNS numeric LANGUAGE sql IMMUTABLE
 SET search_path = public, extensions AS $f$
  SELECT replace(m[1], ',', '.')::numeric * CASE m[2] WHEN 'MCG' THEN 1 ELSE 1000 END
    FROM (SELECT regexp_match(upper(coalesce(p_nombre, '')), '(\d+(?:[.,]\d+)?)\s*(MCG|MG)(?![A-Z])') AS m) x
   WHERE m IS NOT NULL;
$f$;
REVOKE EXECUTE ON FUNCTION public.dosis_del_nombre(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dosis_del_nombre(text) TO authenticated, service_role;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_alternativas(bigint,integer)'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$DECLARE v_clave text; v_erp int; v_res json;$q$,
     $q$DECLARE v_clave text; v_erp int; v_res json; v_dn numeric;$q$),
    ($q$  IF v_clave IS NULL OR length(v_clave) < 3 OR v_clave IN ('NO APLICA', 'INSUMO') THEN RETURN '[]'::json; END IF;
$q$,
     $q$  IF v_clave IS NULL OR length(v_clave) < 3 OR v_clave IN ('NO APLICA', 'INSUMO') THEN RETURN '[]'::json; END IF;
  -- La dosis que dice el nombre: segunda llave contra un principio activo mal cargado.
  SELECT public.dosis_del_nombre(p.nombre) INTO v_dn FROM public.products p WHERE p.id = p_product;
$q$),
    ($q$           AND ex.existencia > 0
$q$,
     $q$           AND ex.existencia > 0
           AND (v_dn IS NULL OR position(',' IN v_clave) > 0
                OR public.dosis_del_nombre(p.nombre) IS NULL OR public.dosis_del_nombre(p.nombre) = v_dn)
$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'preventa_alternativas no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
