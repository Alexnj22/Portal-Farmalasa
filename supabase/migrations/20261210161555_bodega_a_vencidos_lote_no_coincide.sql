SET lock_timeout = '5s';

-- Un motivo más para pasar del estante a vencidos: el lote físico no coincide
-- con el registrado (usuario, 2026-12-10).
ALTER TABLE public.bodega_a_vencidos
  DROP CONSTRAINT bodega_a_vencidos_motivo_check,
  ADD CONSTRAINT bodega_a_vencidos_motivo_check CHECK (
    (sentido = 'a_vencidos' AND motivo IN ('proximo_a_vencer', 'vencido', 'danado', 'devolucion', 'retiro', 'lote_no_coincide', 'otro'))
    OR (sentido = 'al_estante' AND motivo IN ('error', 'buen_estado', 'otro'))
  );
