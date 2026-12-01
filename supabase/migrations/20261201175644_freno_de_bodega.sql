SET lock_timeout = '5s';

-- El freno de Bodega (2026-12-01): una fila más de traslado_interruptor que
-- consultan aplicar-movimiento-inventario, aplicar-traslado-inventario,
-- enviar-producto-erp y corregir-lote-inventario (_shared/bodega-en-pausa.ts).
-- Nace APAGADO: se enciende desde Mantenimiento antes de aplicar el conteo
-- total de Bodega en la caja.
ALTER TABLE public.traslado_interruptor DROP CONSTRAINT traslado_interruptor_accion_check;
ALTER TABLE public.traslado_interruptor ADD CONSTRAINT traslado_interruptor_accion_check
  CHECK (accion = ANY (ARRAY['enviar','recibir','devolver_enviar','devolver_recibir',
                             'sobrante_enviar','sobrante_recibir','anular','bodega']));

INSERT INTO public.traslado_interruptor (accion, pausado, motivo)
VALUES ('bodega', false, NULL)
ON CONFLICT (accion) DO NOTHING;
