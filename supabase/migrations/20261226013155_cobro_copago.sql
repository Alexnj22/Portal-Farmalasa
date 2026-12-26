-- jsonb-agg: `cobro_caja_ensayo_comparar` agrega los productos de UNA venta (un puñado), como en la definición viva.
-- El cobro del mostrador, para el 1 de enero (2026-12-24).
--
--  1. El copago de Mapfre viaja con el cobro y se guarda en su fila. Lo anota el
--     servidor cuando llega la factura (`confirmar-pendientes-caja` →
--     `operar-caja`), una sola vez y a nombre de quien cobró. Antes lo anotaba la
--     pantalla: si la persona salía, se perdía sin aviso.
--     `caja_dinero_sin_confirmar` lo cuenta mientras no esté anotado.
--  2. Cada toque de «Cobrar» es un intento con número propio. Con eso, «Revisar si
--     se cobró» puede decir que NO con certeza: anula el intento que no llegó.
--  3. El ensayo compara el descuento por puntos (-999) con el producto 0.
SET lock_timeout = '5s';

ALTER TABLE public.cobro_kiosco_cobros
  ADD COLUMN IF NOT EXISTS copago jsonb,
  ADD COLUMN IF NOT EXISTS copago_estado text,
  ADD COLUMN IF NOT EXISTS copago_at timestamptz,
  ADD COLUMN IF NOT EXISTS copago_aviso text,
  ADD COLUMN IF NOT EXISTS copago_movimiento_id bigint;
ALTER TABLE public.cobro_kiosco_cobros DROP CONSTRAINT IF EXISTS cobro_kiosco_cobros_copago_estado_check;
ALTER TABLE public.cobro_kiosco_cobros ADD CONSTRAINT cobro_kiosco_cobros_copago_estado_check
  CHECK (copago_estado IN ('pendiente', 'anotando', 'anotado', 'falta', 'sin_cobro'));
COMMENT ON COLUMN public.cobro_kiosco_cobros.copago IS
  'Lo que pagó el asegurado de Mapfre: {asegurado_id, monto, forma_pago, comprobante_total, boleta, lectura, motivo_sin_comprobante, foto_url}.';
COMMENT ON COLUMN public.cobro_kiosco_cobros.copago_estado IS
  'pendiente: lo anota el servidor · anotando: apartado para escribirlo · anotado · falta: se anota a mano · sin_cobro: administración dijo que no se pagó.';
CREATE INDEX IF NOT EXISTS cobro_kiosco_cobros_copago_por_anotar_idx
  ON public.cobro_kiosco_cobros (branch_id, created_at) WHERE copago_estado IN ('pendiente', 'anotando', 'falta');

-- ── Los intentos de cobro ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cobro_kiosco_intentos (
  id uuid PRIMARY KEY,
  preventa_id bigint NOT NULL REFERENCES public.preventas(id) ON DELETE CASCADE,
  empleado_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  terminado_at timestamptz,
  anulado_at timestamptz
);
COMMENT ON TABLE public.cobro_kiosco_intentos IS
  'Cada toque de «Cobrar». Vivo = sin terminar ni anular y de menos de 7 minutos (más que lo que vive una función). Se borran a los 7 días.';
CREATE INDEX IF NOT EXISTS cobro_kiosco_intentos_preventa_idx ON public.cobro_kiosco_intentos (preventa_id);
CREATE INDEX IF NOT EXISTS cobro_kiosco_intentos_created_idx ON public.cobro_kiosco_intentos (created_at);
ALTER TABLE public.cobro_kiosco_intentos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cobro_kiosco_intentos_select ON public.cobro_kiosco_intentos;
CREATE POLICY cobro_kiosco_intentos_select ON public.cobro_kiosco_intentos FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('caja_vales', 'can_view')));
REVOKE ALL ON public.cobro_kiosco_intentos FROM anon, authenticated;
GRANT SELECT ON public.cobro_kiosco_intentos TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cobro_kiosco_intentos TO service_role;

-- Empezar. 'ok' · 'anulado' (alguien ya revisó y contestó que no se cobró) ·
-- 'repetido' (el mismo toque llegó dos veces). `otro`: hay otro intento vivo.
CREATE OR REPLACE FUNCTION public.cobro_intento_empezar(p_intento uuid, p_preventa bigint, p_empleado uuid)
RETURNS json LANGUAGE plpgsql SET search_path = public, extensions
AS $$
DECLARE v_anulado timestamptz; v_que text := 'ok';
BEGIN
  DELETE FROM public.cobro_kiosco_intentos WHERE created_at < now() - interval '7 days';
  INSERT INTO public.cobro_kiosco_intentos (id, preventa_id, empleado_id)
  VALUES (p_intento, p_preventa, p_empleado) ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT anulado_at INTO v_anulado FROM public.cobro_kiosco_intentos WHERE id = p_intento;
    v_que := CASE WHEN v_anulado IS NULL THEN 'repetido' ELSE 'anulado' END;
  END IF;
  RETURN json_build_object('que', v_que, 'otro', EXISTS (
    SELECT 1 FROM public.cobro_kiosco_intentos
     WHERE preventa_id = p_preventa AND id <> p_intento AND terminado_at IS NULL AND anulado_at IS NULL
       AND created_at > now() - interval '7 minutes'));
END $$;

CREATE OR REPLACE FUNCTION public.cobro_intento_terminar(p_intento uuid)
RETURNS void LANGUAGE sql SET search_path = public, extensions
AS $$ UPDATE public.cobro_kiosco_intentos SET terminado_at = now() WHERE id = p_intento AND terminado_at IS NULL $$;

-- ¿Hay un intento de esta preventa corriendo? Con `p_intento`, si ese toque no
-- llegó nunca queda anulado: aunque llegue tarde, ya no cobra.
CREATE OR REPLACE FUNCTION public.cobro_intento_revisar(p_intento uuid, p_preventa bigint)
RETURNS boolean LANGUAGE plpgsql SET search_path = public, extensions
AS $$
BEGIN
  IF p_intento IS NOT NULL THEN
    INSERT INTO public.cobro_kiosco_intentos (id, preventa_id, anulado_at)
    VALUES (p_intento, p_preventa, now()) ON CONFLICT (id) DO NOTHING;
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.cobro_kiosco_intentos
                  WHERE preventa_id = p_preventa AND terminado_at IS NULL AND anulado_at IS NULL
                    AND created_at > now() - interval '7 minutes');
END $$;

-- ── El copago de Mapfre ────────────────────────────────────────────────────
-- Apartar UN copago para anotarlo. Todo se lee de la base; el candado de la fila
-- hace que, si lo piden dos a la vez, sólo uno reciba `ok`.
CREATE OR REPLACE FUNCTION public.copago_mapfre_tomar(p_preventa bigint)
RETURNS json LANGUAGE plpgsql SET search_path = public, extensions
AS $$
DECLARE
  k public.cobro_kiosco_cobros; s public.sales_invoices; v_mov bigint; v_monto numeric; v_falta text;
BEGIN
  SELECT * INTO k FROM public.cobro_kiosco_cobros WHERE preventa_id = p_preventa FOR UPDATE;
  IF NOT FOUND OR k.estado <> 'finalizada' OR k.copago IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'Esa venta no tiene un copago por anotar.');
  END IF;
  IF k.copago_estado IS DISTINCT FROM 'pendiente' THEN
    RETURN json_build_object('ok', false, 'estado', k.copago_estado, 'error', 'Ese copago ya se está anotando o ya se anotó.');
  END IF;
  SELECT * INTO s FROM public.sales_invoices WHERE erp_invoice_id = k.externo_id AND branch_id = k.branch_id;
  IF NOT FOUND THEN RETURN json_build_object('ok', false, 'error', 'La factura todavía no llega.'); END IF;
  IF s.customer_id IS DISTINCT FROM public.mapfre_customer_id() THEN
    RETURN json_build_object('ok', false, 'error', 'Esa factura no es de Mapfre.');
  END IF;
  IF NOT public.venta_valida(s.estado) THEN
    RETURN json_build_object('ok', false, 'error', 'Esa factura está anulada.');
  END IF;

  SELECT id INTO v_mov FROM public.caja_movimientos_portal
   WHERE invoice_id = s.id AND tipo_codigo = 'MAPFRE' AND anulado_at IS NULL LIMIT 1;
  IF v_mov IS NOT NULL OR public.mapfre_ya_cobrada(s.id) THEN
    UPDATE public.cobro_kiosco_cobros SET copago_estado = 'anotado', copago_at = now(), copago_aviso = NULL,
           copago_movimiento_id = v_mov WHERE id = k.id;
    RETURN json_build_object('ok', false, 'estado', 'anotado', 'error', 'Ese copago ya estaba anotado.');
  END IF;

  SELECT round(sum(i.total_linea), 2) INTO v_monto
    FROM public.sales_invoice_items i WHERE i.invoice_id = s.id AND i.erp_product_id = 0;
  -- El renglón del copago (producto 0) puede llegar después que la factura: sin él
  -- sigue pendiente, no se da por distinto.
  IF v_monto IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'La factura todavía no llega completa.');
  END IF;

  v_falta := CASE
    WHEN v_monto IS DISTINCT FROM (k.copago->>'monto')::numeric THEN
      'La factura dice otro copago que el que se cobró. Revísalo y anótalo en Mi caja, Pago de Mapfre.'
    WHEN NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = k.empleado_id AND e.status = 'ACTIVO') THEN
      'Quien cobró ya no está activo. Anótalo en Mi caja, Pago de Mapfre.'
    -- Mismo criterio que `mapfre_facturas` (ANOTADA_COMO_OTRO): anotarlo otra vez lo duplicaría.
    WHEN EXISTS (SELECT 1 FROM public.caja_movimientos_portal m
                  WHERE m.branch_id = k.branch_id AND m.fecha = s.fecha AND m.tipo = 'ENTRADA' AND m.anulado_at IS NULL
                    AND coalesce(m.tipo_codigo, 'OTRO_ENTRADA') = 'OTRO_ENTRADA' AND abs(m.monto - v_monto) < 0.01) THEN
      'Hay un ingreso «Otro» de ese día por el mismo monto. Revisa si es este copago antes de anotarlo.'
  END;
  IF v_falta IS NOT NULL THEN
    UPDATE public.cobro_kiosco_cobros SET copago_estado = 'falta', copago_at = now(), copago_aviso = v_falta WHERE id = k.id;
    RETURN json_build_object('ok', false, 'estado', 'falta', 'error', v_falta);
  END IF;

  UPDATE public.cobro_kiosco_cobros SET copago_estado = 'anotando', copago_at = now() WHERE id = k.id;
  RETURN json_build_object('ok', true, 'branch_id', k.branch_id, 'empleado_id', k.empleado_id, 'invoice_id', s.id,
    'clave', 'copago-' || k.preventa_id, 'copago', k.copago,
    'dia', (k.created_at AT TIME ZONE 'America/El_Salvador')::date);
END $$;

-- En qué quedó. Lo dice la base: si el ingreso está escrito, quedó anotado (y si
-- la caja no contestó, ese movimiento sin número es el que cuenta como
-- pendiente). Si no está, no se tocó la caja: `operar-caja` escribe antes de mandar.
CREATE OR REPLACE FUNCTION public.copago_mapfre_cerrar(p_preventa bigint, p_aviso text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SET search_path = public, extensions
AS $$
DECLARE k public.cobro_kiosco_cobros; v_inv bigint; v_mov bigint; v_queda text;
BEGIN
  SELECT * INTO k FROM public.cobro_kiosco_cobros WHERE preventa_id = p_preventa FOR UPDATE;
  IF NOT FOUND OR k.copago_estado IS DISTINCT FROM 'anotando' THEN RETURN k.copago_estado; END IF;
  SELECT id INTO v_inv FROM public.sales_invoices WHERE erp_invoice_id = k.externo_id AND branch_id = k.branch_id;
  SELECT id INTO v_mov FROM public.caja_movimientos_portal
   WHERE invoice_id = v_inv AND tipo_codigo = 'MAPFRE' AND anulado_at IS NULL LIMIT 1;
  v_queda := CASE WHEN v_mov IS NOT NULL OR public.mapfre_ya_cobrada(v_inv) THEN 'anotado' ELSE 'pendiente' END;
  UPDATE public.cobro_kiosco_cobros
     SET copago_estado = v_queda, copago_at = now(), copago_movimiento_id = v_mov,
         copago_aviso = CASE WHEN v_queda = 'pendiente' THEN left(p_aviso, 300) END
   WHERE id = k.id;
  RETURN v_queda;
END $$;

-- Los que ya se pueden anotar. Antes suelta los que quedaron a medias hace más de
-- 7 minutos (una función no vive tanto).
CREATE OR REPLACE FUNCTION public.copago_mapfre_por_anotar()
RETURNS json LANGUAGE plpgsql SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.copago_mapfre_cerrar(preventa_id, 'El intento anterior no terminó.')
     FROM public.cobro_kiosco_cobros
    WHERE copago_estado = 'anotando' AND copago_at < now() - interval '7 minutes';
  RETURN (SELECT coalesce(json_agg(json_build_object('preventa_id', t.preventa_id, 'branch_id', t.branch_id)), '[]'::json)
    FROM (SELECT k.preventa_id, k.branch_id FROM public.cobro_kiosco_cobros k
           WHERE k.copago_estado = 'pendiente' AND k.estado = 'finalizada'
             AND (k.created_at AT TIME ZONE 'America/El_Salvador')::date = (now() AT TIME ZONE 'America/El_Salvador')::date
             AND EXISTS (SELECT 1 FROM public.sales_invoices s JOIN public.sales_invoice_items i ON i.invoice_id = s.id
                          WHERE s.erp_invoice_id = k.externo_id AND i.erp_product_id = 0)
           ORDER BY k.copago_at LIMIT 20) t);
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['cobro_intento_empezar(uuid, bigint, uuid)', 'cobro_intento_terminar(uuid)',
    'cobro_intento_revisar(uuid, bigint)', 'copago_mapfre_tomar(bigint)', 'copago_mapfre_cerrar(bigint, text)',
    'copago_mapfre_por_anotar()'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.caja_hay_por_confirmar()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  -- Cada minuto hasta los 32 min (a los 30 se avisa); después, cada 10. Los
  -- mismos 32 de `CADA_MINUTO_HASTA` en la función: se mueven juntos.
  SELECT EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros
                  WHERE estado IN ('cobrando', 'finalizando', 'incierta')
                    AND updated_at < now() - interval '3 minutes'
                    AND updated_at > now() - CASE WHEN extract(minute FROM now())::int % 10 = 0 THEN interval '24 hours' ELSE interval '32 minutes' END)
      OR EXISTS (SELECT 1 FROM public.solventaciones
                  WHERE estado IN ('cobrando', 'incierta') AND externo_id IS NOT NULL
                    AND updated_at < now() - interval '3 minutes'
                    AND updated_at > now() - CASE WHEN extract(minute FROM now())::int % 10 = 0 THEN interval '24 hours' ELSE interval '32 minutes' END)
      -- El copago de Mapfre de un cobro de hoy (2026-12-24): su factura ya llegó, o
      -- quien lo estaba anotando se quedó a medias.
      OR EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros k
                  WHERE k.copago_estado IN ('pendiente', 'anotando') AND k.estado = 'finalizada'
                    AND k.created_at > now() - CASE WHEN extract(minute FROM now())::int % 10 = 0 THEN interval '24 hours' ELSE interval '32 minutes' END
                    AND (k.created_at AT TIME ZONE 'America/El_Salvador')::date = (now() AT TIME ZONE 'America/El_Salvador')::date
                    AND CASE k.copago_estado WHEN 'anotando' THEN k.copago_at < now() - interval '7 minutes'
                        ELSE EXISTS (SELECT 1 FROM public.sales_invoices s
                                       JOIN public.sales_invoice_items i ON i.invoice_id = s.id
                                      WHERE s.erp_invoice_id = k.externo_id AND i.erp_product_id = 0) END);
$function$;

REVOKE EXECUTE ON FUNCTION public.caja_hay_por_confirmar() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.caja_hay_por_confirmar() TO service_role;

CREATE OR REPLACE FUNCTION public.caja_dinero_sin_confirmar(p_branch_id bigint, p_apertura integer DEFAULT NULL::integer, p_fecha date DEFAULT NULL::date, p_freno boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_todo boolean := p_apertura IS NULL AND p_fecha IS NULL;
  v_dia date := coalesce(p_fecha, v_hoy);
  -- Lo que nació después de esto todavía no se enseña en la pantalla.
  v_quieto timestamptz := CASE WHEN p_freno THEN 'infinity'::timestamptz ELSE now() - interval '3 minutes' END;
BEGIN
  -- Sin sesión (el cron, la base) o con la llave de servicio no se pregunta.
  IF coalesce(auth.role(), 'postgres') NOT IN ('service_role', 'postgres') AND NOT (
       (SELECT public.auth_has_module_permission('cortes_caja', 'can_view'))
       AND ((SELECT public.auth_module_scope('cortes_caja')) = 'ALL'
            OR p_branch_id = (SELECT public.auth_employee_branch_id()))) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED' USING ERRCODE = '42501';
  END IF;

  RETURN (
  WITH z AS (
    SELECT DISTINCT fecha FROM public.cortes_caja
    WHERE branch_id = p_branch_id AND tipo = 'Z' AND estado <> 'DESCARTADO'
  ),
  movs AS (
    SELECT 'movimiento'::text AS clase, m.id::text AS id, m.id AS movimiento, m.tipo, m.monto, m.concepto,
           CASE WHEN coalesce(m.clave_envio, '') LIKE 'bono-%' THEN 'bonos' ELSE 'mi_caja' END AS donde,
           m.envio_aviso AS aviso, coalesce(m.registrado_at, m.created_at) AS registrado_at,
           m.envio_intentado_at AS intentado_at, m.fecha,
           m.clave_envio, m.tipo_codigo, m.recibido_texto, m.registrado_por, m.bolsa_operacion_id
    FROM public.caja_movimientos_portal m
    WHERE m.branch_id = p_branch_id AND m.anulado_at IS NULL AND m.erp_movimiento_id IS NULL
      AND coalesce(m.forma_pago, 'EFECTIVO') = 'EFECTIVO'
      -- Un bono que el jefe de sucursal ya confirmó a mano («sí salió»,
      -- `resolver_pago_bono_sin_confirmar`) queda sin número y está resuelto.
      AND NOT EXISTS (SELECT 1 FROM public.promocion_pago b WHERE b.movimiento_id = m.id AND b.estado = 'pagado')
      AND (v_todo OR m.erp_apertura_id = p_apertura OR (p_apertura IS NULL AND m.fecha = v_dia))
  ),
  correcciones AS (
    -- Una corrección a EFECTIVO que ya se intentó mandar y no tiene número:
    -- el ingreso pudo haber entrado a la caja (las 4 de tarjeta viejas con
    -- `envio_intentado_at` no tienen solicitud pendiente y no cuentan).
    SELECT 'correccion'::text, a.id::text, m.id, 'ENTRADA'::text, m.monto, m.concepto, 'solicitudes'::text,
           m.envio_aviso, a.created_at, m.envio_intentado_at, (m.envio_intentado_at AT TIME ZONE 'America/El_Salvador')::date,
           m.clave_envio, m.tipo_codigo, m.recibido_texto, m.registrado_por, m.bolsa_operacion_id
    FROM public.approval_requests a
    JOIN public.caja_movimientos_portal m ON m.id = (a.metadata->>'movimiento_portal')::bigint
    WHERE a.type = 'CAJA_MOVIMIENTO_CHANGE' AND a.status = 'PENDING'
      AND a.metadata->>'que' = 'FORMA' AND a.metadata->>'forma_nueva' = 'EFECTIVO'
      AND m.branch_id = p_branch_id AND m.anulado_at IS NULL AND m.erp_movimiento_id IS NULL
      AND m.envio_intentado_at IS NOT NULL
      AND (v_todo OR (m.envio_intentado_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  cobros_credito AS (
    -- Un envío a un crédito que nunca terminó. Todo por `created_at`: al
    -- retomarlo cambia `tomado_at`, y con él cada toque lo escondería otro rato
    -- y le cambiaría el día.
    SELECT 'cobro_credito'::text, e.clave, NULL::bigint, 'ENTRADA'::text,
           (SELECT sum((c->>'monto')::numeric) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.plan->'cobros') = 'array' THEN e.plan->'cobros' ELSE '[]'::jsonb END) c),
           'Cobro de crédito'::text,
           CASE WHEN e.clave LIKE 'correccion:%' THEN 'solicitudes'
                WHEN e.created_at < now() - interval '30 minutes' AND e.tomado_at < now() - interval '10 minutes' THEN 'resolver'
                WHEN e.clave LIKE 'resolver:%' THEN 'solicitudes'
                ELSE 'cuentas_por_cobrar' END,
           CASE WHEN e.clave LIKE 'correccion:%' THEN 'Corrección de un abono sin terminar: vuelve a aprobarla en Solicitudes.'
                ELSE 'Abono a crédito sin terminar. No lo cobres otra vez.' END, e.created_at, e.tomado_at, (e.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, NULL::text, NULL::text, e.tomado_por, NULL::bigint
    FROM public.creditos_cobro_envios e
    WHERE e.branch_id = p_branch_id AND e.estado = 'en_curso' AND e.created_at < v_quieto
      AND (v_todo OR (e.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  abonos_por_reponer AS (
    SELECT 'abono_por_reponer'::text, r.id::text, NULL::bigint, 'ENTRADA'::text, r.monto, ('Abono por reponer · crédito ' || r.credito_erp),
           'cuentas_por_cobrar'::text, left(r.ultimo_error, 200), r.created_at, r.ultimo_intento_at, (r.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::bigint
    FROM public.creditos_abonos_por_reponer r
    WHERE r.branch_id = p_branch_id AND r.repuesto_at IS NULL AND r.cerrado_at IS NULL
      AND (v_todo OR (r.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  cobros_mostrador AS (
    -- Un cobro en mostrador a medias: sin terminar hace más de 3 min, incierto,
    -- o finalizado con abonos que siguen aplicándose.
    -- Con abonos a medias la clase es otra: se resuelve anotando los abonos
    -- (creditos-erp `resolver_abonos_mostrador`), no diciendo si se cobró.
    SELECT CASE WHEN k.estado = 'finalizada' THEN 'abonos_mostrador' ELSE 'cobro_mostrador' END::text, k.id::text, NULL::bigint, 'ENTRADA'::text, k.total, ('Cobro de la preventa ' || coalesce(k.numero, k.preventa_id::text)),
           CASE WHEN k.estado = 'guardada' THEN 'cobro'
                WHEN k.estado = 'finalizada' THEN CASE WHEN k.created_at < now() - interval '30 minutes' AND k.updated_at < now() - interval '3 minutes' THEN 'resolver' ELSE 'cuentas_por_cobrar' END
                WHEN k.updated_at > now() - interval '30 minutes'
                     AND NOT (jsonb_typeof(k.detalle->'mixto') = 'array'
                              AND EXISTS (SELECT 1 FROM jsonb_array_elements(k.detalle->'mixto') x WHERE x->>'pago' <> 'credito'))
                  THEN 'automatico'
                ELSE 'resolver' END,
           CASE WHEN k.estado = 'finalizada' THEN 'Los abonos de este cobro quedaron a medias. No los cobres otra vez.' ELSE left(k.error, 200) END, k.created_at, k.updated_at, (k.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, NULL::text, NULL::text, k.empleado_id, NULL::bigint
    FROM public.cobro_kiosco_cobros k
    WHERE k.branch_id = p_branch_id
      AND ((k.estado IN ('cobrando', 'guardada', 'finalizando') AND k.updated_at < v_quieto)
           OR k.estado = 'incierta'
           -- `abonos_en_curso` es un OBJETO y se quita al terminar: que exista basta.
           OR (k.estado = 'finalizada' AND k.respuestas ? 'abonos_en_curso' AND k.updated_at < v_quieto))
      AND (v_todo OR (k.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  copagos_mapfre AS (
    -- La venta de Mapfre se cobró y lo que pagó el asegurado no está anotado
    -- (2026-12-24): sin esto el corte salía con sobrante. Deja de contar en
    -- cuanto está anotado, también a mano, o si la venta se anuló.
    SELECT 'copago_mapfre'::text, k.id::text, NULL::bigint, 'ENTRADA'::text, (k.copago->>'monto')::numeric,
           ('Copago de Mapfre · preventa ' || coalesce(k.numero, k.preventa_id::text)),
           CASE WHEN k.created_at < now() - interval '30 minutes' THEN 'resolver'
                WHEN k.copago_estado = 'falta' THEN 'pago_mapfre' ELSE 'automatico' END,
           -- Pasado el día ya no se anota solo (`copago_mapfre_por_anotar`).
           CASE WHEN (k.created_at AT TIME ZONE 'America/El_Salvador')::date IN (SELECT fecha FROM z)
                  THEN 'Ese día ya se cerró sin anotar lo que pagó el asegurado. Lo resuelve administración.'
                WHEN (k.created_at AT TIME ZONE 'America/El_Salvador')::date < v_hoy AND k.copago_estado <> 'falta'
                  THEN 'Es de un día anterior y ya no se anota solo. Anótalo en Mi caja, Pago de Mapfre.'
                ELSE coalesce(left(k.copago_aviso, 200), CASE WHEN k.copago_estado = 'falta'
                       THEN 'Falta anotar lo que pagó el asegurado. Anótalo en Mi caja, Pago de Mapfre.'
                       ELSE 'Se anota solo cuando llegue la factura. No lo anotes otra vez.' END) END,
           k.created_at, k.copago_at, (k.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, 'MAPFRE'::text, NULL::text, k.empleado_id, NULL::bigint
    FROM public.cobro_kiosco_cobros k
    LEFT JOIN public.sales_invoices s ON s.erp_invoice_id = k.externo_id
    WHERE k.branch_id = p_branch_id AND k.estado = 'finalizada'
      AND k.copago_estado IN ('pendiente', 'anotando', 'falta')
      AND k.created_at < v_quieto
      AND (s.id IS NULL OR (public.venta_valida(s.estado) AND NOT public.mapfre_ya_cobrada(s.id)))
      AND (v_todo OR (k.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  solventaciones AS (
    -- Una solventación a medias: la venta nueva sin terminar, incierta, o al
    -- contado sin su vale (el vale, cuando existe, sale arriba como movimiento).
    SELECT 'solventacion'::text, s.id::text, s.vale_mov_id, 'SALIDA'::text, coalesce(s.total_caja, s.total), ('Solventación de la venta ' || coalesce(s.numero, s.invoice_id::text)),
           CASE WHEN s.estado IN ('cobrando', 'incierta') AND s.externo_id IS NOT NULL
                     AND s.updated_at > now() - interval '30 minutes' THEN 'automatico'
                WHEN s.estado IN ('cobrando', 'incierta', 'enviando_venta') THEN 'resolver'
                ELSE 'ventas' END, left(s.error, 200), s.created_at, s.updated_at, (s.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, NULL::text, NULL::text, s.employee_id, NULL::bigint
    FROM public.solventaciones s
    WHERE s.branch_id = p_branch_id
      AND ((s.estado IN ('cargada', 'enviando_venta', 'en_caja', 'cobrando', 'guardada') AND s.updated_at < v_quieto)
           OR s.estado = 'incierta'
           OR (s.estado = 'finalizada' AND s.pago = 'contado' AND s.vale_mov_id IS NULL))
      AND (v_todo OR (s.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  todo AS (
    SELECT * FROM movs UNION ALL SELECT * FROM correcciones UNION ALL SELECT * FROM cobros_credito
    UNION ALL SELECT * FROM abonos_por_reponer UNION ALL SELECT * FROM cobros_mostrador UNION ALL SELECT * FROM solventaciones
    UNION ALL SELECT * FROM copagos_mapfre
  )
  SELECT coalesce(json_agg(json_build_object(
      'clase', t.clase, 'id', t.id, 'movimiento', t.movimiento, 'tipo', t.tipo, 'monto', t.monto,
      'concepto', t.concepto, 'donde', t.donde, 'aviso', t.aviso,
      'registrado_at', t.registrado_at, 'intentado_at', t.intentado_at, 'fecha', t.fecha,
      'clave_envio', t.clave_envio, 'tipo_codigo', t.tipo_codigo, 'recibido_texto', t.recibido_texto,
      'registrado_por', CASE WHEN t.registrado_por IS NULL THEN NULL
                             ELSE json_build_object('id', t.registrado_por, 'nombre', (SELECT e.name FROM public.employees e WHERE e.id = t.registrado_por)) END,
      'operacion_bolsa', CASE WHEN t.bolsa_operacion_id IS NULL THEN NULL ELSE (
          SELECT json_build_object('id', o.id, 'folio', o.folio, 'monto', o.monto,
            'repartos', (SELECT coalesce(json_agg(json_build_object('bolsa', b.id, 'folio', b.folio, 'monto', bm.monto, 'estado', b.estado) ORDER BY bm.id), '[]'::json)
                         FROM public.bolsas_movimientos bm JOIN public.bolsas b ON b.id = bm.bolsa_id
                         WHERE bm.operacion_id = o.id AND bm.anulado_at IS NULL))
          FROM public.bolsas_operaciones o WHERE o.id = t.bolsa_operacion_id) END,
      'estado', CASE WHEN t.fecha < v_hoy OR t.fecha IN (SELECT fecha FROM z) THEN 'dia_cerrado' ELSE 'sin_confirmar' END
    ) ORDER BY t.registrado_at), '[]'::json)
  FROM todo t);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.caja_dinero_sin_confirmar(bigint, integer, date, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_dinero_sin_confirmar(bigint, integer, date, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.caja_resolver_pendiente(p_clase text, p_id text, p_decision text, p_motivo text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_motivo text := btrim(coalesce(p_motivo, ''));
  v_limite timestamptz := now() - interval '30 minutes';
  v_branch bigint;
  v_estado text;
  v_cuando timestamptz;
  v_guardada boolean;
  v_queda text;
  v_mixto boolean;
BEGIN
  IF NOT public.caja_puede_resolver() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED' USING ERRCODE = '42501';
  END IF;
  IF length(v_motivo) < 10 THEN RAISE EXCEPTION 'MOTIVO_CORTO'; END IF;

  IF p_clase = 'cobro_mostrador' THEN
    IF p_decision NOT IN ('cobrada', 'no_cobrada') THEN RAISE EXCEPTION 'DECISION_INVALIDA'; END IF;
    SELECT k.branch_id, k.estado, k.updated_at, (coalesce(k.respuestas, '{}'::jsonb) ? 'guardado'),
           EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(k.detalle->'mixto') = 'array' THEN k.detalle->'mixto' ELSE '[]'::jsonb END) x WHERE x->>'pago' <> 'credito')
      INTO v_branch, v_estado, v_cuando, v_guardada, v_mixto
      FROM public.cobro_kiosco_cobros k WHERE k.id::text = p_id FOR UPDATE;
    IF NOT FOUND OR v_estado NOT IN ('cobrando', 'finalizando', 'incierta') THEN RAISE EXCEPTION 'NO_PENDIENTE'; END IF;
    IF v_cuando > v_limite THEN RAISE EXCEPTION 'TODAVIA_NO'; END IF;
    IF p_decision = 'cobrada' AND v_mixto THEN
      UPDATE public.cobro_kiosco_cobros SET estado = 'finalizada', error = NULL, updated_at = now(),
             respuestas = coalesce(respuestas, '{}'::jsonb) || jsonb_build_object('abonos_en_curso', jsonb_build_object('abonando', 0))
       WHERE id::text = p_id;
      v_queda := 'faltan_abonos';
    ELSIF p_decision = 'cobrada' THEN
      UPDATE public.cobro_kiosco_cobros SET estado = 'finalizada', error = NULL, updated_at = now() WHERE id::text = p_id;
      v_queda := 'finalizada';
    ELSIF v_guardada THEN
      UPDATE public.cobro_kiosco_cobros SET estado = 'guardada', error = 'Resuelto a mano: ' || v_motivo, updated_at = now() WHERE id::text = p_id;
      v_queda := 'guardada';
    ELSE
      DELETE FROM public.cobro_kiosco_cobros WHERE id::text = p_id;
      v_queda := 'sin_cobro';
    END IF;

  ELSIF p_clase = 'solventacion' THEN
    IF p_decision NOT IN ('cobrada', 'no_cobrada') THEN RAISE EXCEPTION 'DECISION_INVALIDA'; END IF;
    SELECT s.branch_id, s.estado, s.updated_at, (coalesce(s.respuestas, '{}'::jsonb) ? 'guardado')
      INTO v_branch, v_estado, v_cuando, v_guardada
      FROM public.solventaciones s WHERE s.id::text = p_id FOR UPDATE;
    IF NOT FOUND OR v_estado NOT IN ('enviando_venta', 'cobrando', 'incierta') THEN RAISE EXCEPTION 'NO_PENDIENTE'; END IF;
    IF v_cuando > v_limite THEN RAISE EXCEPTION 'TODAVIA_NO'; END IF;
    v_queda := CASE WHEN p_decision = 'cobrada' THEN 'finalizada' WHEN v_guardada THEN 'guardada' ELSE 'en_caja' END;
    UPDATE public.solventaciones
       SET estado = v_queda, error = CASE WHEN p_decision = 'cobrada' THEN NULL ELSE 'Resuelto a mano: ' || v_motivo END,
           updated_at = now()
     WHERE id::text = p_id;

  ELSIF p_clase = 'copago_mapfre' THEN
    -- 'cobrada' = ya está anotado de otra forma; 'no_cobrada' = el asegurado no
    -- pagó. Ninguna escribe en la caja: para anotarlo está Pago de Mapfre.
    IF p_decision NOT IN ('cobrada', 'no_cobrada') THEN RAISE EXCEPTION 'DECISION_INVALIDA'; END IF;
    -- «anotando» de un intento que murió: nadie lo suelta pasado el día.
    SELECT k.branch_id, k.copago_estado, CASE WHEN k.copago_estado = 'anotando' THEN k.copago_at ELSE k.created_at END
      INTO v_branch, v_estado, v_cuando
      FROM public.cobro_kiosco_cobros k WHERE k.id::text = p_id FOR UPDATE;
    IF NOT FOUND OR v_estado IS NULL OR v_estado NOT IN ('pendiente', 'anotando', 'falta') THEN RAISE EXCEPTION 'NO_PENDIENTE'; END IF;
    IF v_cuando > v_limite THEN RAISE EXCEPTION 'TODAVIA_NO'; END IF;
    v_queda := CASE WHEN p_decision = 'cobrada' THEN 'anotado' ELSE 'sin_cobro' END;
    UPDATE public.cobro_kiosco_cobros
       SET copago_estado = v_queda, copago_at = now(), copago_aviso = 'Resuelto a mano: ' || v_motivo
     WHERE id::text = p_id;

  ELSIF p_clase IN ('cobro_credito', 'abonos_mostrador') THEN
    RAISE EXCEPTION 'ANOTAR_EN_CREDITOS';

  ELSE
    RAISE EXCEPTION 'DECISION_INVALIDA';
  END IF;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity, branch_id)
  VALUES (v_yo, (SELECT name FROM public.employees WHERE id = v_yo), 'CAJA_PENDIENTE_RESUELTO_A_MANO', p_id,
          jsonb_build_object('clase', p_clase, 'decision', p_decision, 'motivo', v_motivo,
                             'estado_antes', v_estado, 'queda', v_queda),
          'ADMIN_PANEL', 'WARNING', v_branch);

  RETURN json_build_object('ok', true, 'clase', p_clase, 'id', p_id, 'decision', p_decision, 'queda', v_queda);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.caja_resolver_pendiente(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_resolver_pendiente(text, text, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cobro_caja_ensayo_comparar()
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_comparadas int := 0;
  v_fallidas   int := 0;
  v_sin        int := 0;
  v_purgadas   int := 0;
BEGIN
  -- Las que tienen factura (con sus productos ya sincronizados) y un plan armado.
  WITH pend AS (
    SELECT e.id, e.plan, s.id AS sid, s.total AS s_total, s.tipo_documento AS s_tipo, s.cod_vendedor AS s_vend
      FROM public.cobro_caja_ensayos e
      JOIN public.sales_invoices s ON s.erp_invoice_id = e.externo_id AND s.branch_id = e.branch_id
     WHERE e.comparado_at IS NULL
       AND e.plan ? 'guardado'
       AND s.created_at < now() - interval '2 minutes'
       AND EXISTS (SELECT 1 FROM public.sales_invoice_items i WHERE i.invoice_id = s.id)
  ), cmp AS (
    SELECT p.id,
           jsonb_strip_nulls(jsonb_build_object(
             'total', CASE WHEN abs(coalesce((p.plan->'totales'->>'total')::numeric, -1) - p.s_total) >= 0.005
                           THEN jsonb_build_object('ensayo', (p.plan->'totales'->>'total')::numeric, 'caja', p.s_total) END,
             'documento', CASE WHEN p.plan->'cabecera'->>'tipo_documento' IS DISTINCT FROM p.s_tipo
                               THEN jsonb_build_object('ensayo', p.plan->'cabecera'->>'tipo_documento', 'caja', p.s_tipo) END,
             'vendedor', CASE WHEN nullif(p.plan->'cabecera'->>'codvende', '') IS DISTINCT FROM nullif(p.s_vend, '')
                              THEN jsonb_build_object('ensayo', p.plan->'cabecera'->>'codvende', 'caja', p.s_vend) END,
             'productos', CASE WHEN a.lineas IS DISTINCT FROM b.lineas
                               THEN jsonb_build_object('ensayo', a.lineas, 'caja', b.lineas) END
           )) AS dif
      FROM pend p
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_array(pid, round(sub, 2)) ORDER BY pid) AS lineas
          FROM (SELECT CASE WHEN regexp_replace(r->>'id', '\s', '', 'g') = '-999' THEN 0 -- el descuento por puntos: la venta lo trae como producto 0
                       ELSE regexp_replace(r->>'id', '\s', '', 'g')::bigint END AS pid, sum(replace(r->>'subtotal', ',', '')::numeric) AS sub
                  FROM jsonb_array_elements((p.plan->'guardado'->>'json_arr')::jsonb) r
                 WHERE regexp_replace(r->>'id', '\s', '', 'g') ~ '^([0-9]+|-999)$'
                 GROUP BY 1) x) a
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_array(erp_product_id, round(t, 2)) ORDER BY erp_product_id) AS lineas
          FROM (SELECT i.erp_product_id, sum(i.total_linea) AS t
                  FROM public.sales_invoice_items i WHERE i.invoice_id = p.sid GROUP BY 1) y) b
  )
  UPDATE public.cobro_caja_ensayos e
     SET comparado_at = now(), cuadra = (c.dif = '{}'::jsonb), diferencias = nullif(c.dif, '{}'::jsonb)
    FROM cmp c WHERE c.id = e.id;
  GET DIAGNOSTICS v_comparadas = ROW_COUNT;

  -- El ensayo no se pudo armar y la venta igual se cobró: cuenta como falla del ensayo.
  UPDATE public.cobro_caja_ensayos e
     SET comparado_at = now(), cuadra = false,
         diferencias = jsonb_build_object('ensayo_fallo', e.plan->>'error')
   WHERE e.comparado_at IS NULL AND NOT (e.plan ? 'guardado')
     AND EXISTS (SELECT 1 FROM public.sales_invoices s WHERE s.erp_invoice_id = e.externo_id AND s.branch_id = e.branch_id);
  GET DIAGNOSTICS v_fallidas = ROW_COUNT;

  -- Dos días sin factura: la preventa se borró o nunca se cobró. No se juzga.
  UPDATE public.cobro_caja_ensayos e
     SET comparado_at = now(), cuadra = NULL, diferencias = jsonb_build_object('sin_factura', true)
   WHERE e.comparado_at IS NULL AND e.captado_at < now() - interval '2 days';
  GET DIAGNOSTICS v_sin = ROW_COUNT;

  DELETE FROM public.cobro_caja_ensayos WHERE created_at < now() - interval '60 days';
  GET DIAGNOSTICS v_purgadas = ROW_COUNT;

  RETURN json_build_object('comparadas', v_comparadas, 'fallidas', v_fallidas, 'sin_factura', v_sin, 'purgadas', v_purgadas);
END;
$function$;

-- Las que salieron «no cuadra» sólo por eso se comparan otra vez (7 en producción).
UPDATE public.cobro_caja_ensayos
   SET comparado_at = NULL, cuadra = NULL, diferencias = NULL
 WHERE cuadra = false AND diferencias->'productos'->'caja' @> '[[0]]'::jsonb;
SELECT public.cobro_caja_ensayo_comparar();
