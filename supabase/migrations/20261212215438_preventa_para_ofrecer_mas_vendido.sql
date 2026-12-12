SET lock_timeout = '5s';
-- Ola de la venta, pedido de Diseño aprobado por el usuario (2026-12-12): con
-- la venta vacía, «Lo más vendido hoy» de la sucursal reemplaza a «Con esto».
-- La regla vive en UN sitio, `sala_mas_vendido`, y la leen el cuadro «Lo más
-- vendido hoy» del Hoy del mostrador (como_va_la_sala_hoy) y
-- preventa_para_ofrecer.mas_vendido: los dos dan la misma lista.
--   Orden: en más facturas, y a igual, más unidades facturadas.
--   Antes el Hoy agrupaba por la DESCRIPCIÓN del renglón; ahora por producto
--   (la descripción de un mismo producto puede variar entre facturas).

-- LANGUAGE sql sin SET: se inlinea en quien la llama y planifica con los
-- argumentos reales (como venta_valida). Todo va calificado con `public.`.
CREATE OR REPLACE FUNCTION public.sala_mas_vendido(p_branch bigint, p_desde date, p_hasta date)
 RETURNS TABLE (product_id integer, nombre text, ventas bigint, cantidad numeric)
 LANGUAGE sql STABLE AS $f$
  SELECT i.erp_product_id, max(i.descripcion), count(DISTINCT i.invoice_id), sum(i.cantidad)
    FROM public.sales_invoices s
    JOIN public.sales_invoice_items i ON i.invoice_id = s.id
   WHERE s.branch_id = p_branch AND s.fecha BETWEEN p_desde AND p_hasta AND public.venta_valida(s.estado)
     AND coalesce(i.erp_product_id, 0) <> 0
   GROUP BY i.erp_product_id;
$f$;
REVOKE EXECUTE ON FUNCTION public.sala_mas_vendido(bigint, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sala_mas_vendido(bigint, date, date) TO authenticated, service_role;

-- El Hoy del mostrador lee la regla compartida.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.como_va_la_sala_hoy(bigint)'::regprocedure);
  v_viejo text := $q$                    FROM (SELECT i.descripcion d, sum(i.cantidad) c, count(DISTINCT i.invoice_id) n, max(p.foto_url) f
                            FROM public.sales_invoices s
                            JOIN public.sales_invoice_items i ON i.invoice_id = s.id
                            LEFT JOIN public.products p ON p.id = i.erp_product_id
                           WHERE s.branch_id = p_branch_id AND s.fecha = v_hoy AND public.venta_valida(s.estado)
                             AND coalesce(i.erp_product_id, 0) <> 0
                           GROUP BY i.descripcion
                           ORDER BY count(DISTINCT i.invoice_id) DESC, sum(i.cantidad) DESC
                           LIMIT 5) x));$q$;
  v_nuevo text := $q$                    FROM (SELECT m.nombre d, m.cantidad c, m.ventas n, p.foto_url f
                            FROM public.sala_mas_vendido(p_branch_id, v_hoy, v_hoy) m
                            LEFT JOIN public.products p ON p.id = m.product_id
                           ORDER BY m.ventas DESC, m.cantidad DESC
                           LIMIT 5) x));$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_viejo, ''))) / length(v_viejo) <> 1 THEN
    RAISE EXCEPTION 'como_va_la_sala_hoy no tiene el trozo esperado, no se toca';
  END IF;
  EXECUTE replace(v_def, v_viejo, v_nuevo);
END $$;

-- preventa_para_ofrecer.mas_vendido: con existencia, lo de hoy; si hoy da
-- menos de c_mas_vendido, se completa con los últimos 7 días.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_para_ofrecer(bigint)'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$  c_dias_sin_venta  CONSTANT int := 60;   -- «sin ventas en N días»
$q$,
     $q$  c_dias_sin_venta  CONSTANT int := 60;   -- «sin ventas en N días»
  c_mas_vendido     CONSTANT int := 12;   -- «Lo más vendido hoy»
  c_dias_completar  CONSTANT int := 7;    -- si hoy da poco, se completa con estos días
$q$),
    ($q$  SELECT json_build_object(
    'corto_vence',$q$,
     $q$  SELECT json_build_object(
    'mas_vendido', (SELECT coalesce(json_agg(json_build_object('product_id', t.product_id, 'nombre', t.nombre, 'foto', t.foto,
                                                               'existencia', t.existencia, 'vendido', t.vendido, 'ventas', t.ventas,
                                                               'de_hoy', t.de_hoy)
                                             ORDER BY t.de_hoy DESC, t.ventas DESC, t.vendido DESC, t.nombre), '[]'::json)
        FROM (SELECT * FROM (
                SELECT m.product_id, p.nombre, p.foto_url AS foto, e.existencia, m.cantidad AS vendido, m.ventas,
                       (m.desde = v_hoy) AS de_hoy,
                       row_number() OVER (PARTITION BY m.product_id ORDER BY m.desde DESC) AS k
                  FROM (SELECT h.*, v_hoy AS desde FROM public.sala_mas_vendido(p_branch, v_hoy, v_hoy) h
                        UNION ALL
                        SELECT w.*, v_hoy - c_dias_completar FROM public.sala_mas_vendido(p_branch, v_hoy - c_dias_completar, v_hoy) w) m
                  JOIN exist e ON e.id = m.product_id
                  JOIN public.products p ON p.id = m.product_id AND p.activo IS DISTINCT FROM false AND NOT coalesce(p.oculto_en_ventas, false)) z
               WHERE z.k = 1
               ORDER BY z.de_hoy DESC, z.ventas DESC, z.vendido DESC, z.nombre
               LIMIT c_mas_vendido) t),
    'corto_vence',$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'preventa_para_ofrecer no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
