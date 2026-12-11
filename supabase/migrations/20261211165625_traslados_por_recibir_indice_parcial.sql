-- Traslados por recibir: índice parcial con el MISMO predicado de la función.
--
-- get_traslados_por_recibir corre ~12k veces al día (el tablero de cada sala),
-- media 129 ms y hasta 1.3 s. Recorría las 4,212 solicitudes de traslado
-- aprobadas —evaluando la policy de approval_requests y dos lecturas de jsonb
-- por fila— para quedarse con ~20 despachadas y sin recibir. El índice parcial
-- guarda sólo esas ~20, y como su predicado es el texto exacto del WHERE de la
-- función, el planificador lo usa también con el plan genérico (no depende de
-- ningún parámetro). Ordenado por updated_at, que es el orden que devuelve.
--
-- Medido como empleado (cuenta de QA) en transacción deshecha:
-- todas las salas 75 ms / 1,873 bloques → 1.6 ms / 148;
-- una sala 19 ms / 1,157 → 0.6 ms / 21. Resultado con md5 idéntico (20 filas).
--
-- Si se cambia el WHERE de get_traslados_por_recibir, este índice se cambia con él:
-- con un predicado distinto deja de servir sin dar ningún error.
SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS approval_requests_traslado_por_recibir
  ON public.approval_requests (updated_at)
  WHERE type = 'INVENTORY_TRANSFER_REQUEST' AND status = 'APPROVED'
    AND coalesce(metadata->>'erp_traslado', '') NOT IN ('', 'false', '0')
    AND coalesce(metadata->>'erp_recibido', '') IN ('', 'false', '0');
