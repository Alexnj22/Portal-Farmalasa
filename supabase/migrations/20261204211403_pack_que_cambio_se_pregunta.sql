SET lock_timeout = '5s';

-- Un pack que cambió desde la última vez no se separa solo (2026-12-04): se
-- guarda cómo venía en la factura para poder comparar.
ALTER TABLE public.compra_renglon_particion
  ADD COLUMN descripcion text,
  ADD COLUMN precio numeric;

DROP FUNCTION public.guardar_particion_renglon(text, text, jsonb, bigint);

CREATE FUNCTION public.guardar_particion_renglon(
  p_emisor_nit text, p_llave text, p_partes jsonb, p_document_id bigint DEFAULT NULL,
  p_descripcion text DEFAULT NULL, p_precio numeric DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_emp uuid;
  v_nit text := nullif(btrim(coalesce(p_emisor_nit,'')),'');
  v_llave text := nullif(btrim(coalesce(p_llave,'')),'');
  v_n int;
  v_malas int;
  v_suma numeric;
BEGIN
  IF NOT public.auth_can_edit_any(ARRAY['compras','facturas_compra','cargar_compra']) THEN
    RAISE EXCEPTION 'No tienes permiso para partir productos de compra.';
  END IF;
  IF v_nit IS NULL OR v_llave IS NULL THEN
    RAISE EXCEPTION 'Falta el proveedor o su código de producto.';
  END IF;
  IF jsonb_typeof(coalesce(p_partes,'null'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Las partes no son válidas.';
  END IF;
  IF p_document_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.purchase_dte_documents d WHERE d.id = p_document_id AND d.emisor_nit = v_nit
  ) THEN
    RAISE EXCEPTION 'Esa factura no es de este proveedor.';
  END IF;

  SELECT e.id INTO v_emp FROM public.employees e
   WHERE e.id = public.auth_employee_id() AND e.status = 'ACTIVO';

  v_n := jsonb_array_length(p_partes);
  IF v_n = 0 AND p_document_id IS NULL THEN
    -- Dejar entero, recordado: se borra la regla y la excepción de cualquier
    -- factura. Con «código|barras» (Diszasa), también la del mismo código con
    -- otras barras: si no, volvería a preguntar.
    DELETE FROM public.compra_renglon_particion
     WHERE emisor_nit = v_nit
       AND (llave = v_llave
            OR (v_llave ~ '^\d+\|\d+$' AND llave ~ '^\d+\|\d+$'
                AND split_part(llave, '|', 1) = split_part(v_llave, '|', 1)));
    RETURN;
  END IF;

  IF v_n > 0 THEN
    IF v_n > 6 THEN RAISE EXCEPTION 'Un producto de la factura se parte en 6 como máximo.'; END IF;
    SELECT count(*) FILTER (WHERE NOT (
             (x->>'product_id') ~ '^[0-9]+$'
             AND (x->>'unidades') ~ '^[0-9]+$' AND (x->>'unidades')::numeric BETWEEN 1 AND 1000
             AND (x->>'porcentaje') ~ '^[0-9]+(\.[0-9]+)?$' AND (x->>'porcentaje')::numeric > 0
           )),
           sum(CASE WHEN (x->>'porcentaje') ~ '^[0-9]+(\.[0-9]+)?$' THEN (x->>'porcentaje')::numeric END)
      INTO v_malas, v_suma
      FROM jsonb_array_elements(p_partes) x;
    IF v_malas > 0 THEN RAISE EXCEPTION 'Cada parte lleva un producto, unidades enteras y su parte del costo.'; END IF;
    IF v_suma <> 100 THEN RAISE EXCEPTION 'El costo tiene que sumar 100 %% (va en %).', v_suma; END IF;
    IF v_n = 1 AND (p_partes->0->>'unidades')::numeric < 2 THEN
      RAISE EXCEPTION 'Con un solo producto de 1 unidad no hay nada que partir.';
    END IF;
    IF (SELECT count(DISTINCT x->>'product_id') FROM jsonb_array_elements(p_partes) x) <> v_n THEN
      RAISE EXCEPTION 'El mismo producto está dos veces.';
    END IF;
    IF (SELECT count(*) FROM public.products p
         WHERE p.id IN (SELECT (x->>'product_id')::integer FROM jsonb_array_elements(p_partes) x)) <> v_n THEN
      RAISE EXCEPTION 'Uno de los productos no existe.';
    END IF;
  END IF;

  INSERT INTO public.compra_renglon_particion (emisor_nit, llave, document_id, partes, creado_por, descripcion, precio)
  VALUES (v_nit, v_llave, p_document_id, p_partes, v_emp, nullif(btrim(coalesce(p_descripcion,'')),''), p_precio)
  ON CONFLICT ON CONSTRAINT compra_renglon_particion_unica DO UPDATE
     SET partes = EXCLUDED.partes, creado_por = EXCLUDED.creado_por, updated_at = now(),
         descripcion = EXCLUDED.descripcion, precio = EXCLUDED.precio;

  -- Lo que se recuerda vale de inmediato: sin excepción vieja en otras facturas.
  IF p_document_id IS NULL THEN
    DELETE FROM public.compra_renglon_particion
     WHERE emisor_nit = v_nit AND llave = v_llave AND document_id IS NOT NULL;
  END IF;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.guardar_particion_renglon(text, text, jsonb, bigint, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guardar_particion_renglon(text, text, jsonb, bigint, text, numeric) TO authenticated, service_role;
