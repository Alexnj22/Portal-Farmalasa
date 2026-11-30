-- Pagar en línea sin crear el pedido antes de pagar (2026-11-30, decisión del
-- usuario). Antes, «Pagar en línea» insertaba el pedido en `app_reservas` y
-- después abría el cobro: si la persona cerraba sin pagar, el pedido quedaba
-- reservado «con pago pendiente» y la sala ya lo veía.
--
-- Ahora el pedido viaja como BORRADOR en la fila del cobro
-- (`app_reservas_pagos.borrador`, las filas tal como se habrían insertado) y
-- nace en uno de dos momentos, los dos por `app_pedido_de_borrador`:
--   · n1co aprueba el pago → `n1co-pagos` lo crea justo antes de
--     `app_reserva_pago_confirmar`, que lo marca pagado.
--   · la persona no pagó y elige «Pagar en la sucursal» → `app-clientes` lo
--     crea sin pagar. Si después llega el pago, lo paga como a cualquier pedido.
-- El candado de la fila del cobro + `borrador_creado_at` hacen que el aviso y
-- la vuelta del navegador, llegando juntos, lo creen UNA sola vez.
SET lock_timeout = '5s';

ALTER TABLE public.app_reservas_pagos
  ADD COLUMN IF NOT EXISTS borrador jsonb,
  ADD COLUMN IF NOT EXISTS borrador_creado_at timestamptz;

COMMENT ON COLUMN public.app_reservas_pagos.borrador IS
  'Pedido del carrito que todavía no existe: las filas de app_reservas que se insertan al pagar o al elegir pagar en la sucursal (app_pedido_de_borrador).';

CREATE OR REPLACE FUNCTION public.app_pedido_de_borrador(p_pago_id bigint)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  p public.app_reservas_pagos;
  v_ids bigint[];
BEGIN
  SELECT * INTO p FROM public.app_reservas_pagos WHERE id = p_pago_id FOR UPDATE;
  IF NOT FOUND OR p.borrador IS NULL OR jsonb_typeof(p.borrador) <> 'array' THEN
    RETURN json_build_object('ok', false, 'motivo', 'sin_borrador');
  END IF;
  IF p.borrador_creado_at IS NOT NULL THEN
    RETURN json_build_object('ok', true, 'ya', true, 'pedido', p.pedido, 'reservas', p.reservas_ids);
  END IF;
  WITH nuevas AS (
    INSERT INTO public.app_reservas (customer_id, branch_id, producto_id, producto_nombre, cantidad, factor,
        precio_unitario, precio_normal, terminos_version, lista_precio, documento, datos_fiscales,
        entrega, direccion_entrega, pedido, costo_envio)
    SELECT b.customer_id, b.branch_id, b.producto_id, b.producto_nombre, b.cantidad, coalesce(b.factor, 1),
        b.precio_unitario, b.precio_normal, b.terminos_version, b.lista_precio, coalesce(b.documento, 'consumidor_final'), b.datos_fiscales,
        coalesce(b.entrega, 'retiro'), b.direccion_entrega, p.pedido, coalesce(b.costo_envio, 0)
      FROM jsonb_populate_recordset(NULL::public.app_reservas, p.borrador) b
    RETURNING id
  )
  SELECT array_agg(id ORDER BY id) INTO v_ids FROM nuevas;
  UPDATE public.app_reservas_pagos SET borrador_creado_at = now(), reservas_ids = v_ids WHERE id = p.id;
  RETURN json_build_object('ok', true, 'pedido', p.pedido, 'reservas', v_ids);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.app_pedido_de_borrador(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_pedido_de_borrador(bigint) TO service_role;
