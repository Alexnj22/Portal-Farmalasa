-- Preventa: el nombre del convenio para la pantalla (Integración, 2026-12-11).
-- El rótulo tomaba la primera palabra de la ficha del cliente («LUIS», o
-- «DIOCESIS» en mayúsculas y sin tilde); ahora sale de clientes_convenio.nombre.
-- Parte de la definición VIVA de preventa_cliente y le agrega una clave.
SET lock_timeout = '5s';

DO $$
DECLARE d text := pg_get_functiondef('public.preventa_cliente'::regproc);
BEGIN
  IF position('convenio_nombre' in d) = 0 THEN
    d := replace(d, $r$'cubre_monto', (SELECT cc.cubre_monto FROM public.clientes_convenio cc WHERE cc.customer_id = c.id),$r$,
      $r$'cubre_monto', (SELECT cc.cubre_monto FROM public.clientes_convenio cc WHERE cc.customer_id = c.id),
    -- El nombre del convenio para la pantalla: «Diócesis de Chalatenango», no la ficha.
    'convenio_nombre', (SELECT cc.nombre FROM public.clientes_convenio cc WHERE cc.customer_id = c.id),$r$);
    IF position('convenio_nombre' in d) = 0 THEN
      RAISE EXCEPTION 'preventa_cliente no tiene cubre_monto: aplicar antes convenio_cubre_monto';
    END IF;
    EXECUTE d;
  END IF;
END $$;
