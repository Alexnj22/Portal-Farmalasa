-- Revisión de 2c4b60d4b: el juez repite el filtro de la lista. Antes cualquier
-- traslado aprobado servía, aunque fuera de otra sucursal o viejo.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.caja_tipo_condiciones(p_tipo text, p_branch_id integer, p_traslados uuid[] DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  t public.caja_tipos_movimiento;
  v_n int := coalesce(cardinality(p_traslados), 0);
  v_validos int; v_pagados int;
BEGIN
  IF p_tipo IS NULL THEN
    IF v_n > 0 THEN RETURN json_build_object('error', 'Ese movimiento no lleva traslados.'); END IF;
    RETURN json_build_object('monto_fijo', null);
  END IF;
  SELECT * INTO t FROM public.caja_tipos_movimiento WHERE codigo = p_tipo;
  IF NOT FOUND THEN RETURN json_build_object('monto_fijo', null); END IF;
  IF t.sucursales IS NOT NULL AND NOT (p_branch_id = ANY (t.sucursales)) THEN
    RETURN json_build_object('error', t.etiqueta || ' no aplica en esta sucursal.');
  END IF;
  IF v_n > 0 THEN
    IF NOT t.liga_traslados THEN RETURN json_build_object('error', 'Ese movimiento no lleva traslados.'); END IF;
    -- El mismo filtro que la lista (`caja_traslados_por_pagar`): aprobado, de
    -- los últimos 3 días, entre las sucursales del tipo, y que toque a ESTA
    -- sucursal (sale o llega aquí). Así nadie marca como pagado, a mano, el
    -- traslado de otra sucursal o uno viejo.
    SELECT count(*) INTO v_validos FROM public.approval_requests ar
     WHERE ar.id = ANY (p_traslados) AND ar.type = 'INVENTORY_TRANSFER_REQUEST' AND ar.status = 'APPROVED'
       AND ar.updated_at > now() - interval '3 days'
       AND (ar.metadata->>'origen_branch_id') ~ '^[0-9]+$' AND (ar.metadata->>'branch_id') ~ '^[0-9]+$'
       AND (t.sucursales IS NULL OR ((ar.metadata->>'origen_branch_id')::int = ANY (t.sucursales)
                                     AND (ar.metadata->>'branch_id')::int = ANY (t.sucursales)))
       AND p_branch_id IN ((ar.metadata->>'origen_branch_id')::int, (ar.metadata->>'branch_id')::int);
    IF v_validos <> (SELECT count(DISTINCT x) FROM unnest(p_traslados) x) THEN
      RETURN json_build_object('error', 'Uno de los traslados no es de esta sucursal, ya pasó de 3 días o no está aprobado.');
    END IF;
    SELECT count(*) INTO v_pagados FROM public.caja_movimiento_traslados WHERE traslado_id = ANY (p_traslados) AND vivo;
    IF v_pagados > 0 THEN
      RETURN json_build_object('error', CASE WHEN v_pagados = 1 THEN 'Uno de los traslados ya se pagó en otro vale.'
                                             ELSE v_pagados || ' de los traslados ya se pagaron en otro vale.' END);
    END IF;
  END IF;
  RETURN json_build_object('monto_fijo', t.monto_fijo);
END $function$;
REVOKE EXECUTE ON FUNCTION public.caja_tipo_condiciones(text, integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.caja_tipo_condiciones(text, integer, uuid[]) TO service_role;

-- Revisión de 2c4b60d4b: deshacer la anulación de un vale cuyo traslado ya se
-- pagó en otro vale chocaba con el índice y devolvía un 23505 crudo. Hoy nada
-- en el portal deshace una anulación; si algún día alguien lo hace, que lea
-- por qué no se puede.
CREATE OR REPLACE FUNCTION public.caja_movimiento_traslados_al_anular()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.anulado_at IS NULL AND EXISTS (
       SELECT 1 FROM public.caja_movimiento_traslados mio
         JOIN public.caja_movimiento_traslados otro
           ON otro.traslado_id = mio.traslado_id AND otro.vivo AND otro.movimiento_id <> mio.movimiento_id
        WHERE mio.movimiento_id = NEW.id) THEN
    RAISE EXCEPTION 'Uno de los traslados de este vale ya se pagó en otro vale: la anulación no se puede deshacer.'
      USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.caja_movimiento_traslados SET vivo = (NEW.anulado_at IS NULL)
   WHERE movimiento_id = NEW.id AND vivo IS DISTINCT FROM (NEW.anulado_at IS NULL);
  RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.caja_movimiento_traslados_al_anular() FROM PUBLIC, anon, authenticated;
