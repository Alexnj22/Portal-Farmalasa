-- Pagos en línea: la lista de transacciones de n1co y anularlas (2026-11-30,
-- pedido del usuario: «que esté en el portal, para admin, donde se enlisten
-- las transacciones»). La devolución la hace n1co (`POST /api/v3/Refunds`, la
-- Integration API) desde la edge function `pagos-en-linea`; acá vive lo que
-- decide si se puede y lo que queda escrito después.
--
-- Tres pasos y no uno, porque en el medio hay una llamada a n1co que no se
-- puede meter en una transacción:
--   1. `pago_en_linea_devolucion_tomar`: con la fila bloqueada, decide si se
--      puede y marca `devolucion_iniciada_at` (dos personas no devuelven dos
--      veces el mismo pago).
--   2. la función le pide la devolución a n1co.
--   3. `pago_en_linea_devolucion_cerrar` (salió) o `…_soltar` (falló).
SET lock_timeout = '5s';

ALTER TABLE public.app_reservas_pagos DROP CONSTRAINT IF EXISTS app_reservas_pagos_estado_check;
ALTER TABLE public.app_reservas_pagos ADD CONSTRAINT app_reservas_pagos_estado_check
  CHECK (estado = ANY (ARRAY['creado'::text, 'aprobado'::text, 'devuelto'::text]));

ALTER TABLE public.app_reservas_pagos
  ADD COLUMN IF NOT EXISTS devolucion_iniciada_at timestamptz,
  ADD COLUMN IF NOT EXISTS devuelto_at timestamptz,
  ADD COLUMN IF NOT EXISTS devuelto_por uuid,
  ADD COLUMN IF NOT EXISTS devuelto_motivo text,
  ADD COLUMN IF NOT EXISTS devolucion_respuesta jsonb;

ALTER TABLE public.app_reservas_pagos DROP CONSTRAINT IF EXISTS app_reservas_pagos_devuelto_motivo_check;
ALTER TABLE public.app_reservas_pagos ADD CONSTRAINT app_reservas_pagos_devuelto_motivo_check
  CHECK (devuelto_at IS NULL OR length(btrim(coalesce(devuelto_motivo, ''))) BETWEEN 3 AND 300);

COMMENT ON COLUMN public.app_reservas_pagos.devuelto_at IS
  'Cuándo n1co devolvió el pago (estado = devuelto). Lo escribe pago_en_linea_devolucion_cerrar.';

-- Las reservas que pagó este cobro: las que anotó, la del anticipo y las del pedido.
CREATE OR REPLACE FUNCTION public.pago_en_linea_reservas(p public.app_reservas_pagos)
 RETURNS SETOF public.app_reservas
 LANGUAGE sql STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT r.* FROM public.app_reservas r
   WHERE r.id = ANY (coalesce(p.reservas_ids, '{}'::bigint[]))
      OR r.id = p.reserva_id
      OR (p.pedido IS NOT NULL AND r.pedido = p.pedido);
$function$;

-- Por qué NO se puede devolver (NULL = se puede).
CREATE OR REPLACE FUNCTION public.pago_en_linea_bloqueo(p public.app_reservas_pagos)
 RETURNS text
 LANGUAGE plpgsql STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF p.estado = 'devuelto' THEN RETURN 'Ya se devolvió.'; END IF;
  IF p.estado <> 'aprobado' THEN RETURN 'No está pagado.'; END IF;
  IF NOT coalesce(p.es_real, false) THEN RETURN 'Es un pago de prueba.'; END IF;
  IF p.enlace_id IS NULL THEN RETURN 'No tiene número de orden.'; END IF;
  IF p.es_lote OR p.credito_id IS NOT NULL THEN
    RETURN 'Ya se abonó a los créditos del cliente: no se puede devolver desde aquí.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pago_en_linea_reservas(p) r WHERE r.estado = 'retirada') THEN
    RETURN 'Ya se entregó y se facturó.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pago_en_linea_reservas(p) r WHERE r.saldo_favor_usado_at IS NOT NULL OR r.saldo_favor_devuelto_at IS NOT NULL) THEN
    RETURN 'El saldo a favor ya se usó.';
  END IF;
  IF p.devolucion_iniciada_at IS NOT NULL AND p.devolucion_iniciada_at > now() - interval '2 minutes' THEN
    RETURN 'Se está devolviendo ahora mismo.';
  END IF;
  RETURN NULL;
END;
$function$;

-- La lista. Una fila por cobro (los créditos de un lote van como detalle).
CREATE OR REPLACE FUNCTION public.pagos_en_linea_listar(p_desde date, p_hasta date)
 RETURNS json
 LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('pagos_en_linea', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes permiso para ver los pagos en línea.' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(to_json(t) ORDER BY t.pagado_at DESC), '[]'::json) FROM (
      SELECT p.id, p.monto, p.estado, p.pagado_at, p.codigo_autorizacion, p.enlace_id AS orden,
             p.forma_pago, p.pedido, p.devuelto_at, p.devuelto_motivo,
             p.devuelto_por AS devuelto_por_id, (SELECT e.name FROM public.employees e WHERE e.id = p.devuelto_por) AS devuelto_por,
             CASE WHEN p.es_lote OR p.credito_id IS NOT NULL THEN 'creditos'
                  WHEN p.pedido IS NOT NULL THEN 'pedido'
                  ELSE 'anticipo' END AS tipo,
             coalesce(p.pedido, (SELECT 'R-' || lpad(min(r.id)::text, 6, '0') FROM public.pago_en_linea_reservas(p) r)) AS codigo,
             c.id AS cliente_id, c.name AS cliente,
             coalesce(
               (SELECT b.name FROM public.branches b WHERE b.id = p.credito_branch_id),
               (SELECT string_agg(DISTINCT b.name, ', ') FROM public.pago_en_linea_reservas(p) r JOIN public.branches b ON b.id = r.branch_id),
               (SELECT string_agg(DISTINCT b.name, ', ') FROM public.app_reservas_pagos h JOIN public.branches b ON b.id = h.credito_branch_id WHERE h.lote_de = p.id)
             ) AS sucursal,
             (SELECT count(*) FROM public.app_reservas_pagos h WHERE h.lote_de = p.id) AS creditos,
             public.pago_en_linea_bloqueo(p) AS bloqueo
        FROM public.app_reservas_pagos p
        LEFT JOIN public.customers c ON c.id = p.customer_id
       WHERE p.pasarela = 'n1co' AND p.estado IN ('aprobado', 'devuelto') AND p.lote_de IS NULL
         AND coalesce(p.es_real, false)
         AND (p.pagado_at AT TIME ZONE 'America/El_Salvador')::date BETWEEN p_desde AND p_hasta
    ) t
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.pago_en_linea_devolucion_tomar(p_pago_id bigint)
 RETURNS json
 LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE p public.app_reservas_pagos; v_bloqueo text;
BEGIN
  SELECT * INTO p FROM public.app_reservas_pagos WHERE id = p_pago_id FOR UPDATE;
  IF NOT FOUND THEN RETURN json_build_object('ok', false, 'error', 'No existe ese pago.'); END IF;
  v_bloqueo := public.pago_en_linea_bloqueo(p);
  IF v_bloqueo IS NOT NULL THEN RETURN json_build_object('ok', false, 'error', v_bloqueo); END IF;
  UPDATE public.app_reservas_pagos SET devolucion_iniciada_at = now() WHERE id = p.id;
  RETURN json_build_object('ok', true, 'orden', p.enlace_id, 'monto', p.monto);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pago_en_linea_devolucion_soltar(p_pago_id bigint)
 RETURNS void
 LANGUAGE sql SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  UPDATE public.app_reservas_pagos SET devolucion_iniciada_at = NULL WHERE id = p_pago_id AND estado = 'aprobado';
$function$;

-- n1co ya devolvió: el cobro queda devuelto y sus reservas canceladas SIN
-- saldo a favor (`pago_estado = 'devuelto'` en el mismo UPDATE hace que
-- `app_reservas_guardas` no lo genere); a las que ya estaban cerradas con
-- saldo sin usar se les quita, porque el dinero ya volvió a la tarjeta.
CREATE OR REPLACE FUNCTION public.pago_en_linea_devolucion_cerrar(p_pago_id bigint, p_employee uuid, p_motivo text, p_respuesta jsonb)
 RETURNS json
 LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE p public.app_reservas_pagos; v_ids bigint[];
BEGIN
  SELECT * INTO p FROM public.app_reservas_pagos WHERE id = p_pago_id FOR UPDATE;
  IF NOT FOUND OR p.estado <> 'aprobado' THEN RETURN json_build_object('ok', false, 'error', 'El pago ya no está pagado.'); END IF;
  SELECT array_agg(r.id) INTO v_ids FROM public.pago_en_linea_reservas(p) r;
  UPDATE public.app_reservas_pagos
     SET estado = 'devuelto', devuelto_at = now(), devuelto_por = p_employee,
         devuelto_motivo = btrim(p_motivo), devolucion_respuesta = p_respuesta, devolucion_iniciada_at = NULL
   WHERE id = p.id;
  UPDATE public.app_reservas
     SET estado = 'cancelada', pago_estado = 'devuelto', cerrada_at = now(), cerrada_por = p_employee
   WHERE id = ANY (coalesce(v_ids, '{}')) AND estado NOT IN ('cancelada', 'vencida', 'retirada');
  UPDATE public.app_reservas
     SET pago_estado = 'devuelto', saldo_favor = NULL, saldo_favor_vence = NULL, saldo_favor_origen = NULL
   WHERE id = ANY (coalesce(v_ids, '{}')) AND estado IN ('cancelada', 'vencida')
     AND saldo_favor_usado_at IS NULL AND saldo_favor_devuelto_at IS NULL;
  RETURN json_build_object('ok', true, 'reservas', v_ids);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pago_en_linea_reservas(public.app_reservas_pagos) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.pago_en_linea_bloqueo(public.app_reservas_pagos) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.pago_en_linea_devolucion_tomar(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.pago_en_linea_devolucion_soltar(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.pago_en_linea_devolucion_cerrar(bigint, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.pagos_en_linea_listar(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pago_en_linea_reservas(public.app_reservas_pagos) TO service_role;
GRANT EXECUTE ON FUNCTION public.pago_en_linea_bloqueo(public.app_reservas_pagos) TO service_role;
GRANT EXECUTE ON FUNCTION public.pago_en_linea_devolucion_tomar(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.pago_en_linea_devolucion_soltar(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.pago_en_linea_devolucion_cerrar(bigint, uuid, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.pagos_en_linea_listar(date, date) TO authenticated, service_role;

-- El permiso: Gerente General (2) y Administrador (3), decisión del usuario.
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve, scope)
SELECT r.id, 'pagos_en_linea', true, true, false, 'ALL' FROM public.roles r WHERE r.id IN (2, 3)
ON CONFLICT DO NOTHING;
