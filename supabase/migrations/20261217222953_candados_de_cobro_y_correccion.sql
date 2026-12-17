SET lock_timeout = '5s';

-- Candados de dinero (revisión del 2026-12-17).
--
-- 1. El cobro del kiosco tiene un estado más, «finalizando»: sólo un pedido
--    pasa de «guardada» a finalizar. Antes, dos reintentos desde «guardada»
--    finalizaban los dos y, con pago mixto, abonaban dos veces al crédito.
--    Para `preventa_anular` cuenta como cobrada (estado <> 'cobrando').
ALTER TABLE public.cobro_kiosco_cobros DROP CONSTRAINT cobro_kiosco_cobros_estado_check;
ALTER TABLE public.cobro_kiosco_cobros ADD CONSTRAINT cobro_kiosco_cobros_estado_check
  CHECK (estado = ANY (ARRAY['cobrando', 'guardada', 'finalizando', 'finalizada', 'incierta']));

-- 2. Una sola reposición vigente por crédito: dos correcciones a la vez del
--    mismo crédito confundirían sus abonos nuevos. `reposicionPendiente` ya lo
--    frena al entrar; esto lo garantiza aunque lleguen juntas.
CREATE UNIQUE INDEX creditos_abonos_por_reponer_un_vigente_uq
  ON public.creditos_abonos_por_reponer (branch_id, credito_erp)
  WHERE repuesto_at IS NULL AND cerrado_at IS NULL;
