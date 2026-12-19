-- Salida de caja «Traslado entre sucursales» (2026-12-19). Decisiones del usuario:
--  · «salida de caja, solo es valido para salud 1,2,3. al dar salida de efectivo
--    con ese motivo, para confirmar se debe escanear o poner nombre y usuario de
--    la persona que lo retira (asi como retiro de efectivo).»
--  · «el o los traslados. si aplica» → un vale puede cubrir cero, uno o varios
--    traslados; cada traslado se paga una sola vez mientras su vale esté vivo.
--  · «por viaje.» → $1 por vale, sin importar cuántos traslados lleve. El monto
--    vive en el TIPO (`monto_fijo`): cambiarlo es una fila, no una migración.
SET lock_timeout = '5s';

-- ── El catálogo aprende tres cosas ──────────────────────────────────────────
ALTER TABLE public.caja_tipos_movimiento
  ADD COLUMN IF NOT EXISTS monto_fijo numeric CHECK (monto_fijo IS NULL OR monto_fijo > 0),
  ADD COLUMN IF NOT EXISTS sucursales integer[],
  ADD COLUMN IF NOT EXISTS liga_traslados boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.caja_tipos_movimiento.monto_fijo IS
  'Si tiene valor, el movimiento sale con ESTE monto aunque la pantalla mande otro (operar-caja lo impone).';
COMMENT ON COLUMN public.caja_tipos_movimiento.sucursales IS
  'Sucursales (branches.id) donde vale el tipo; null = todas.';
COMMENT ON COLUMN public.caja_tipos_movimiento.liga_traslados IS
  'El movimiento puede llevar los traslados que paga (caja_movimiento_traslados).';

INSERT INTO public.caja_tipos_movimiento
  (codigo, etiqueta, sentido, pide_boleta, pide_persona, foto, lleva_comprobante, leyenda, orden, activo,
   identifica_receptor, sin_comprobante_autoriza, monto_fijo, sucursales, liga_traslados)
VALUES
  ('TRASLADO_SUCURSALES', 'Traslado entre sucursales', 'SALIDA', false, true, 'NO', false,
   'Pago de $1 por viaje a quien llevó el traslado. Confirma quien lo retira.', 35, true,
   true, false, 1, ARRAY[4, 25, 27], true)
ON CONFLICT (codigo) DO NOTHING;

-- ── Qué traslados pagó cada vale ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.caja_movimiento_traslados (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  movimiento_id bigint NOT NULL REFERENCES public.caja_movimientos_portal(id) ON DELETE CASCADE,
  traslado_id   uuid   NOT NULL REFERENCES public.approval_requests(id),
  -- Se apaga cuando el vale se anula: el traslado vuelve a poder pagarse.
  vivo          boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (movimiento_id, traslado_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS caja_movimiento_traslados_una_vez
  ON public.caja_movimiento_traslados (traslado_id) WHERE vivo;
CREATE INDEX IF NOT EXISTS caja_movimiento_traslados_traslado_idx
  ON public.caja_movimiento_traslados (traslado_id);
ALTER TABLE public.caja_movimiento_traslados ENABLE ROW LEVEL SECURITY;
-- Ve los traslados de un vale quien ve el vale.
CREATE POLICY caja_movimiento_traslados_select ON public.caja_movimiento_traslados FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.caja_movimientos_portal m WHERE m.id = movimiento_id));
REVOKE TRUNCATE ON public.caja_movimiento_traslados FROM anon, authenticated;

-- Al anular el vale, sus traslados quedan libres.
CREATE OR REPLACE FUNCTION public.caja_movimiento_traslados_al_anular()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  UPDATE public.caja_movimiento_traslados SET vivo = (NEW.anulado_at IS NULL)
   WHERE movimiento_id = NEW.id AND vivo IS DISTINCT FROM (NEW.anulado_at IS NULL);
  RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.caja_movimiento_traslados_al_anular() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER caja_movimiento_traslados_al_anular
  AFTER UPDATE OF anulado_at ON public.caja_movimientos_portal
  FOR EACH ROW WHEN (OLD.anulado_at IS DISTINCT FROM NEW.anulado_at)
  EXECUTE FUNCTION public.caja_movimiento_traslados_al_anular();

-- ── El juez del tipo: sucursal, monto fijo y traslados ──────────────────────
-- Lo llama operar-caja ANTES de escribir. Devuelve { monto_fijo } o { error }.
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
    SELECT count(*) INTO v_validos FROM public.approval_requests
     WHERE id = ANY (p_traslados) AND type = 'INVENTORY_TRANSFER_REQUEST' AND status = 'APPROVED';
    IF v_validos <> (SELECT count(DISTINCT x) FROM unnest(p_traslados) x) THEN
      RETURN json_build_object('error', 'Uno de los traslados no existe o no está aprobado.');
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

-- ── La lista para elegir: traslados de los últimos 3 días entre las sucursales
-- del tipo, aprobados y sin pagar. Sin sucursal de parámetro: la lista es la
-- misma para las tres.
CREATE OR REPLACE FUNCTION public.caja_traslados_por_pagar(p_tipo text DEFAULT 'TRASLADO_SUCURSALES')
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_suc integer[];
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('cortes_caja', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT sucursales INTO v_suc FROM public.caja_tipos_movimiento WHERE codigo = p_tipo AND liga_traslados;
  IF NOT FOUND THEN RETURN '[]'::json; END IF;
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
             'id', ar.id, 'creado', ar.created_at, 'aprobado', ar.updated_at,
             'origen_id', (ar.metadata->>'origen_branch_id')::int, 'origen', ar.metadata->>'origen_branch_name',
             'destino_id', (ar.metadata->>'branch_id')::int, 'destino', ar.metadata->>'branch_name',
             'unidades', ar.metadata->'total_unidades') ORDER BY ar.updated_at DESC), '[]'::json)
      FROM public.approval_requests ar
     WHERE ar.type = 'INVENTORY_TRANSFER_REQUEST' AND ar.status = 'APPROVED'
       AND ar.updated_at > now() - interval '3 days'
       AND (ar.metadata->>'origen_branch_id') ~ '^[0-9]+$' AND (ar.metadata->>'branch_id') ~ '^[0-9]+$'
       AND (v_suc IS NULL OR ((ar.metadata->>'origen_branch_id')::int = ANY (v_suc)
                              AND (ar.metadata->>'branch_id')::int = ANY (v_suc)))
       AND NOT EXISTS (SELECT 1 FROM public.caja_movimiento_traslados l WHERE l.traslado_id = ar.id AND l.vivo)
  );
END $function$;
REVOKE EXECUTE ON FUNCTION public.caja_traslados_por_pagar(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_traslados_por_pagar(text) TO authenticated, service_role;
