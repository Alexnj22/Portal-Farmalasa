-- Un pedido que nace ya pagado (el pago en la app: crea el pedido y enseguida lo
-- marca pagado) mandaba dos avisos a las mismas personas en el mismo segundo.
-- Ahora el primero se completa con «ya está pagada» y no sale otro. Si ese
-- primer aviso no existe, sale el de siempre. Un pedido que se paga más tarde
-- sigue avisando aparte.
-- Además, un pedido de varios productos avisaba «pagada» una vez por producto (el
-- pago los marca uno por uno): ahora sale uno, con el total del pedido.
SET lock_timeout = '5s';
DO $p$
DECLARE
  d text := pg_get_functiondef('public.app_reservas_avisar_cambios()'::regprocedure);
  a text := $a$    CONTINUE WHEN v_dest IS NULL;
$a$;
  n text := $n$    CONTINUE WHEN v_dest IS NULL;
    IF g.evento = 'pagada' AND g.codigo LIKE 'P-%' THEN
      -- El pago marca los productos uno por uno: se avisa con el último.
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.app_reservas x JOIN public.app_reservas_pagos gp ON gp.pedido = x.pedido AND gp.pagado_at = now()
         WHERE x.pedido = g.codigo AND x.pago_estado <> 'pagado' AND x.estado IN ('en_revision', 'pendiente', 'lista')
           AND (gp.reservas_ids IS NULL OR x.id = ANY (gp.reservas_ids)));
      SELECT count(*), min(x.producto_nombre), round(sum(coalesce(x.precio_unitario, 0) * x.cantidad), 2)
        INTO g.productos, g.producto, g.total FROM public.app_reservas x
       WHERE x.pedido = g.codigo AND x.pago_estado = 'pagado' AND x.pagado_at = now() AND x.estado IN ('en_revision', 'pendiente', 'lista');
    END IF;
    -- Nació ya pagado: se completa el aviso de «Nueva reserva», sin mandar otro.
    IF g.evento = 'pagada' AND EXISTS (SELECT 1 FROM public.app_reservas_pagos gp
         WHERE gp.pedido = g.codigo AND gp.borrador_creado_at > now() - interval '2 minutes') THEN
      UPDATE public.notifications a
         SET title = 'Nueva reserva pagada en línea · ' || g.codigo,
             body = replace(a.body, 'Prepárala para cuando venga a retirar.', 'Ya está pagada: en caja no se cobra. Prepárala para cuando venga a retirar.')
       WHERE a.type = 'RESERVA_APP' AND a.recipient_id = ANY (v_dest)
         AND a.created_at > now() - interval '5 minutes' AND a.metadata->>'check_key' = 'reserva_app:' || g.codigo;
      CONTINUE WHEN FOUND;
    END IF;
$n$;
BEGIN
  IF position('Nació ya pagado' IN d) > 0 THEN RETURN; END IF;
  IF length(d) - length(replace(d, a, '')) <> length(a) THEN RAISE EXCEPTION 'app_reservas_avisar_cambios no tiene la forma esperada'; END IF;
  EXECUTE replace(d, a, n);
END $p$;
