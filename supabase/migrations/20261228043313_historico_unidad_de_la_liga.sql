-- Al corregir la unidad de una liga, sus ventas sueltas se ajustan solas.
SET lock_timeout = '5s';

ALTER TABLE public.historico_venta_lineas ADD COLUMN suelta boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.historico_venta_lineas.suelta IS 'Se vendió por unidad aunque el nombre es de caja: su multiplicador es 1/unidad de la liga.';
UPDATE public.historico_venta_lineas SET suelta = true WHERE multiplicador < 1;

CREATE OR REPLACE FUNCTION public.historico_poner_liga(p_id bigint, p_product_id integer, p_factor double precision, p_estado text, p_origen text, p_quien uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v historico_productos; m historico_minmax;
BEGIN
  SELECT * INTO v FROM historico_productos WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
  UPDATE historico_productos
     SET product_id = p_product_id, factor = p_factor, estado = p_estado, liga_origen = p_origen,
         mismo_codigo = EXISTS (SELECT 1 FROM products n WHERE n.id = p_product_id AND historico_codigo(n.codigo_barras) = v.codigo_norm),
         corregido_por = p_quien, corregido_at = now(), updated_at = now()
   WHERE id = p_id;
  -- Lo vendido suelto con nombre de caja cuenta 1/unidad. Si se corrige la unidad
  -- del mismo producto, esas ventas la siguen. Con otro producto no cambian: su
  -- parte de la caja es la misma.
  IF v.product_id = p_product_id AND v.factor IS DISTINCT FROM p_factor AND p_factor >= 1 THEN
    UPDATE historico_venta_lineas SET multiplicador = 1 / p_factor WHERE producto_id = p_id AND suelta;
  END IF;
  -- Un Mín/Máx ya corregido sigue al producto, en las unidades del catálogo.
  IF p_estado IN ('segura', 'probable', 'equivalente') THEN
    SELECT * INTO m FROM historico_minmax WHERE producto_id = p_id AND max_corregido IS NOT NULL;
    IF FOUND THEN
      UPDATE historico_minmax SET min_corregido = floor(m.min_corregido * p_factor), max_corregido = ceil(m.max_corregido * p_factor),
             corregido_por = m.corregido_por, corregido_at = m.corregido_at
       WHERE branch_id = v.branch_id AND product_id = p_product_id AND max_corregido IS NULL;
      IF NOT FOUND THEN
        INSERT INTO historico_minmax (branch_id, product_id, origen, min_corregido, max_corregido, corregido_por, corregido_at)
        VALUES (v.branch_id, p_product_id, 'persona', floor(m.min_corregido * p_factor), ceil(m.max_corregido * p_factor), m.corregido_por, m.corregido_at)
        ON CONFLICT (branch_id, product_id) DO NOTHING;
      END IF;
      DELETE FROM historico_minmax WHERE id = m.id;
    END IF;
  END IF;
END $f$;
