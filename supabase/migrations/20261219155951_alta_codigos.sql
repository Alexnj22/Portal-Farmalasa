-- Alta de productos: «un código que ya es de otro producto» frena también
-- cuando ese código es ALTERNO o de una caja, no sólo el principal (aviso de
-- Revisión, 2026-12-19). Antes `producto_alta_iguales` miraba sólo
-- `products.codigo_barras` y `producto_alta_portal.barcode`; los 1,027 códigos
-- de `producto_presentaciones` distintos del principal y los alternos que se
-- crean desde hoy no se miraban, y un código podía quedar con dos productos en
-- caja.
--
-- `producto_alta_portal.barcodes` guarda TODOS los códigos del alta (unidad y
-- presentaciones); `barcode` sigue siendo el principal. Tabla chica (altas
-- desde el portal), no caliente.
SET lock_timeout = '5s';

ALTER TABLE public.producto_alta_portal ADD COLUMN IF NOT EXISTS barcodes text[];
UPDATE public.producto_alta_portal SET barcodes = ARRAY[barcode] WHERE barcodes IS NULL AND barcode IS NOT NULL;

CREATE OR REPLACE FUNCTION public.producto_alta_iguales(p_nombre text, p_barcode text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_llave text := public.producto_llave_nombre(p_nombre);
  v_norm  text := public.norm_search(p_nombre);
  v_bar   text := nullif(btrim(coalesce(p_barcode, '')), '');
  v_iguales json; v_parecidos json;
BEGIN
  IF length(v_llave) < 3 THEN RETURN json_build_object('iguales', '[]'::json, 'parecidos', '[]'::json); END IF;

  SELECT coalesce(json_agg(x ORDER BY x.por, x.id), '[]'::json) INTO v_iguales FROM (
    SELECT p.id, p.nombre, p.activo, CASE WHEN v_bar IS NOT NULL AND p.codigo_barras = v_bar THEN 'codigo' ELSE 'nombre' END AS por
      FROM products p
     WHERE public.producto_llave_nombre(p.nombre) = v_llave OR (v_bar IS NOT NULL AND p.codigo_barras = v_bar)
    UNION ALL
    -- El código de una presentación (alterno, blíster, caja) o uno anotado aparte.
    SELECT p.id, p.nombre, p.activo, 'codigo'
      FROM producto_presentaciones pp JOIN products p ON p.id = pp.product_id
     WHERE v_bar IS NOT NULL AND btrim(pp.codigo) = v_bar AND p.codigo_barras IS DISTINCT FROM v_bar
    UNION ALL
    SELECT p.id, p.nombre, p.activo, 'codigo'
      FROM producto_codigos pc JOIN products p ON p.id = pc.product_id
     WHERE v_bar IS NOT NULL AND upper(pc.codigo) = upper(v_bar) AND p.codigo_barras IS DISTINCT FROM v_bar
    UNION ALL
    SELECT a.erp_product_id, a.nombre, true,
           CASE WHEN v_bar IS NOT NULL AND (a.barcode = v_bar OR v_bar = ANY (a.barcodes)) THEN 'codigo' ELSE 'nombre' END
      FROM producto_alta_portal a
     WHERE a.estado <> 'fallido'
       AND (public.producto_llave_nombre(a.nombre) = v_llave OR (v_bar IS NOT NULL AND (a.barcode = v_bar OR v_bar = ANY (a.barcodes))))
       AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id = a.erp_product_id)
     LIMIT 5
  ) x;

  SELECT coalesce(json_agg(y ORDER BY y.parecido DESC), '[]'::json) INTO v_parecidos FROM (
    SELECT p.id, p.nombre, p.activo, round(similarity(p.nombre_norm, v_norm)::numeric, 2) AS parecido
      FROM products p
     WHERE p.nombre_norm % v_norm
       AND public.producto_llave_nombre(p.nombre) <> v_llave
       AND similarity(p.nombre_norm, v_norm) >= 0.6
     ORDER BY similarity(p.nombre_norm, v_norm) DESC
     LIMIT 5
  ) y;

  RETURN json_build_object('iguales', v_iguales, 'parecidos', v_parecidos);
END;
$function$;