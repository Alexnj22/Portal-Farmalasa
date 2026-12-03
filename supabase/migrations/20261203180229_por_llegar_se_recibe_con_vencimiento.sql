SET lock_timeout = '5s';

-- Lo que estaba «por llegar» se recibe con su vencimiento (usuario, 2026-12-03).
-- Al cargar entra con uno automático; al llegar, `cargar-compra-erp` lo cambia en
-- Bodega y anota aquí cada recepción: [{unidades, vence, cambio, por, at}].
ALTER TABLE public.compra_por_llegar ADD COLUMN IF NOT EXISTS recibido jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $mig$
DECLARE
  lista text := pg_get_functiondef('public.get_compra_por_llegar_json()'::regprocedure);
  marcar text := pg_get_functiondef('public.compra_por_llegar_marcar(bigint, text, text)'::regprocedure);
  a text := 'g.unidades, g.llegaron, g.costo_unidad,';
  b text := '  UPDATE public.compra_por_llegar
     SET estado = p_estado,';
BEGIN
  IF position(a IN lista) = 0 OR position(b IN marcar) = 0 THEN
    RAISE EXCEPTION 'la función cambió: revisar antes de reescribir';
  END IF;
  EXECUTE replace(lista, a, a || '
               f.recibido, to_char(g.vence, ''YYYY-MM'') AS vence,
               (SELECT coalesce(p.perecedero, false) AND NOT coalesce(p.regulado, true)
                  FROM public.products p WHERE p.id = g.erp_product_id) AS pide_vence,');
  EXECUTE replace(marcar, b, '  IF v_actual = ''llego'' AND EXISTS (
       SELECT 1 FROM public.compra_por_llegar f, jsonb_array_elements(f.recibido) x
        WHERE f.id = p_id AND (x->>''cambio'')::boolean) THEN
    RAISE EXCEPTION ''Ya se cambió el vencimiento en Bodega: no se puede deshacer.'';
  END IF;
' || b);
END $mig$;
