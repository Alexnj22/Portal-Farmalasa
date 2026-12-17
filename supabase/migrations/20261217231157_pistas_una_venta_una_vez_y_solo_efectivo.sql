SET lock_timeout = '5s';

-- Las pistas de una diferencia de corte (pedido del usuario, 2026-12-17):
-- «debes poner ayuda pero tampoco inventar cosas que puedan ocasionar más
-- dudas o confusión». Cada pista es un HECHO registrado, con su hora y su
-- documento; nunca una conjetura: nada de billetes, vueltos, combinaciones de
-- ventas ni historial de la persona. Sin pistas, devuelve [].
--
-- El turno va desde el corte C confirmado anterior del mismo día y sucursal
-- (o el inicio del día) hasta la hora de este corte. Todo se compara en hora
-- de El Salvador. El monto exacto sólo cuenta si UNA sola venta o movimiento
-- del turno lo tiene: con varias es una coincidencia, no una pista. Y sólo
-- en efectivo: una venta con tarjeta del mismo monto no explica una diferencia
-- de efectivo (el cambio de forma de pago ya tiene su propia pista). Una misma
-- venta sale una sola vez, con el hecho más claro (revisión, 2026-12-17).
--
-- INVOKER: el RLS de cada tabla sigue decidiendo qué se ve.
CREATE OR REPLACE FUNCTION public.pistas_de_la_diferencia(p_corte bigint)
RETURNS json
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
WITH c AS (
  SELECT c.id, c.branch_id, c.fecha, c.hora, c.efectivo_otro_corte,
         round(public.corte_diferencia(c.total_declarado, c.diferencia_erp, c.tk_total_caja,
                 c.tk_subtotal, c.tk_vales, c.tk_cobros_credito,
                 c.cobros_portal_efectivo, c.efectivo_otro_corte)
               - public.corte_explicado_hasta(c.id), 2) AS dif,
         coalesce((SELECT max(a.hora) FROM public.cortes_caja a
                    WHERE a.branch_id = c.branch_id AND a.fecha = c.fecha AND a.tipo = 'C'
                      AND a.estado = 'CONFIRMADO' AND a.hora < c.hora AND a.id <> c.id),
                  time '00:00') AS desde,
         ((c.fecha + c.hora) AT TIME ZONE 'America/El_Salvador') AS momento
    FROM public.cortes_caja c
   WHERE c.id = p_corte AND c.hora IS NOT NULL
),
del_monto AS (
  SELECT 'venta_del_monto'::text AS tipo, si.hora AS hora, si.correlativo::text AS documento, si.total AS monto,
         format('Venta %s de $%s en %s, %s', si.correlativo, to_char(si.total, 'FM999990.00'),
                lower(coalesce(si.tipo_pago, 'sin forma de pago')), (to_char(si.hora, 'FMHH12:MI') || CASE WHEN extract(hour FROM si.hora) < 12 THEN ' a. m.' ELSE ' p. m.' END)) AS texto
    FROM c JOIN public.sales_invoices si
      ON si.branch_id = c.branch_id AND si.fecha = c.fecha
     AND si.hora > c.desde AND si.hora <= c.hora
     AND si.total = abs(c.dif) AND public.venta_valida(si.estado)
     AND lower(si.tipo_pago) = 'efectivo'
   WHERE abs(c.dif) >= 1.00
  UNION ALL
  SELECT 'movimiento_del_monto', (m.registrado_at AT TIME ZONE 'America/El_Salvador')::time, coalesce(m.numero_boleta, m.id::text), m.monto,
         format('%s «%s» de $%s, %s', initcap(lower(m.tipo)), m.concepto, to_char(m.monto, 'FM999990.00'), (to_char((m.registrado_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (m.registrado_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
    FROM c JOIN public.caja_movimientos_portal m
      ON m.branch_id = c.branch_id AND m.fecha = c.fecha AND m.anulado_at IS NULL
     AND (m.registrado_at AT TIME ZONE 'America/El_Salvador')::time > c.desde AND (m.registrado_at AT TIME ZONE 'America/El_Salvador')::time <= c.hora
     AND m.monto = abs(c.dif)
   WHERE abs(c.dif) >= 1.00
),
mov_corregido AS (
  SELECT m.erp_movimiento_id, r.updated_at, r.metadata, m.tipo, m.concepto, m.monto, m.numero_boleta, m.id
    FROM c JOIN public.approval_requests r
      ON r.type = 'CAJA_MOVIMIENTO_CHANGE' AND r.status = 'APPROVED'
     AND r.metadata->>'branch_id' = c.branch_id::text
     AND r.created_at >= (c.fecha::timestamp AT TIME ZONE 'America/El_Salvador')
    JOIN public.caja_movimientos_portal m ON m.id = (r.metadata->>'movimiento_portal')::bigint
     AND m.fecha = c.fecha
     AND (m.registrado_at AT TIME ZONE 'America/El_Salvador')::time > c.desde AND (m.registrado_at AT TIME ZONE 'America/El_Salvador')::time <= c.hora
),
pistas AS (
  SELECT * FROM del_monto WHERE (SELECT count(*) FROM del_monto) = 1

  UNION ALL
  -- Una venta en efectivo del turno, anulada DESPUÉS del corte.
  SELECT 'anulada_despues', ((r.metadata->'erp_aplicado'->>'at')::timestamptz AT TIME ZONE 'America/El_Salvador')::time, si.correlativo, si.total,
         format('La venta %s de $%s en efectivo, de las %s, se anuló %s%s, después de este corte',
                si.correlativo, to_char(si.total, 'FM999990.00'), (to_char(si.hora, 'FMHH12:MI') || CASE WHEN extract(hour FROM si.hora) < 12 THEN ' a. m.' ELSE ' p. m.' END),
                CASE WHEN ((r.metadata->'erp_aplicado'->>'at')::timestamptz AT TIME ZONE 'America/El_Salvador')::date <> c.fecha THEN 'el ' || to_char(((r.metadata->'erp_aplicado'->>'at')::timestamptz AT TIME ZONE 'America/El_Salvador')::date, 'DD/MM') || ' ' ELSE '' END,
                'a las ' || (to_char(((r.metadata->'erp_aplicado'->>'at')::timestamptz AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM ((r.metadata->'erp_aplicado'->>'at')::timestamptz AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
    FROM c JOIN public.approval_requests r
      ON r.type = 'ANNULMENT_REQUEST' AND r.status = 'APPROVED'
     AND r.created_at >= (c.fecha::timestamp AT TIME ZONE 'America/El_Salvador')
     AND r.metadata->>'branch_id' = c.branch_id::text
     AND (r.metadata->'erp_aplicado'->>'at')::timestamptz > c.momento
    JOIN public.sales_invoices si ON si.id = (r.metadata->>'invoice_id')::bigint
     AND si.branch_id = c.branch_id AND si.fecha = c.fecha
     AND si.hora > c.desde AND si.hora <= c.hora
   WHERE lower(coalesce(r.metadata->'erp_aplicado'->>'forma_pago_erp', r.metadata->>'tipo_pago')) = 'efectivo'

  UNION ALL
  -- Una venta del turno cuya forma de pago se cambió, con efectivo de un lado.
  SELECT 'forma_de_pago', ((r.metadata->'erp_aplicado'->>'at')::timestamptz AT TIME ZONE 'America/El_Salvador')::time, si.correlativo, si.total,
         format('La venta %s de $%s, de las %s, pasó de %s a %s a las %s',
                si.correlativo, to_char(si.total, 'FM999990.00'), (to_char(si.hora, 'FMHH12:MI') || CASE WHEN extract(hour FROM si.hora) < 12 THEN ' a. m.' ELSE ' p. m.' END),
                lower(r.metadata->'erp_aplicado'->>'de'), lower(r.metadata->'erp_aplicado'->>'a'), (to_char(((r.metadata->'erp_aplicado'->>'at')::timestamptz AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM ((r.metadata->'erp_aplicado'->>'at')::timestamptz AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
    FROM c JOIN public.approval_requests r
      ON r.type = 'PAYMENT_CHANGE_REQUEST' AND r.status = 'APPROVED'
     AND r.created_at >= (c.fecha::timestamp AT TIME ZONE 'America/El_Salvador')
     AND r.metadata->>'branch_id' = c.branch_id::text
     AND r.metadata->'erp_aplicado' ? 'at'
     AND 'efectivo' IN (lower(r.metadata->'erp_aplicado'->>'de'), lower(r.metadata->'erp_aplicado'->>'a'))
    JOIN public.sales_invoices si ON si.id = (r.metadata->>'invoice_id')::bigint
     AND si.branch_id = c.branch_id AND si.fecha = c.fecha
     AND si.hora > c.desde AND si.hora <= c.hora

  UNION ALL
  -- Un abono de crédito en efectivo del turno, anulado.
  SELECT 'abono_anulado', (a.anulado_at AT TIME ZONE 'America/El_Salvador')::time, coalesce(a.erp_abono_id::text, a.documento, a.id::text), a.monto,
         format('El abono de $%s de %s, de las %s, se anuló a las %s', to_char(a.monto, 'FM999990.00'), a.cliente,
                (to_char((a.created_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (a.created_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END), (to_char((a.anulado_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (a.anulado_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
    FROM c JOIN public.creditos_abonos_portal a
      ON a.branch_id = c.branch_id AND a.anulado_at IS NOT NULL
     AND lower(a.forma) = 'efectivo'
     AND (a.created_at AT TIME ZONE 'America/El_Salvador')::date = c.fecha
     AND (a.created_at AT TIME ZONE 'America/El_Salvador')::time > c.desde AND (a.created_at AT TIME ZONE 'America/El_Salvador')::time <= c.hora

  UNION ALL
  -- Un abono de crédito del día al que se le cambió la forma o el monto.
  SELECT 'abono_corregido', (r.updated_at AT TIME ZONE 'America/El_Salvador')::time, r.metadata->>'abono_erp',
         CASE r.metadata->>'que' WHEN 'MONTO'
           THEN abs((r.metadata->>'monto_actual')::numeric - (r.metadata->>'monto_nuevo')::numeric)
           ELSE (r.metadata->>'monto_actual')::numeric END,
         format('El abono %s de %s se corrigió a las %s: %s', r.metadata->>'abono_erp', r.metadata->>'cliente',
                (to_char((r.updated_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (r.updated_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END),
                CASE r.metadata->>'que'
                  WHEN 'FORMA' THEN format('de %s a %s', lower(r.metadata->>'forma_actual'), lower(r.metadata->>'forma_nueva'))
                  WHEN 'MONTO' THEN format('de $%s a $%s', r.metadata->>'monto_actual', r.metadata->>'monto_nuevo')
                  ELSE 'se anuló' END)
    FROM c JOIN public.approval_requests r
      ON r.type = 'ABONO_CREDITO_CHANGE' AND r.status = 'APPROVED'
     AND r.metadata->>'branch_id' = c.branch_id::text
     AND (r.created_at AT TIME ZONE 'America/El_Salvador')::date = c.fecha

  UNION ALL
  -- Un movimiento del turno cambiado o anulado por solicitud.
  SELECT 'movimiento_corregido', (k.updated_at AT TIME ZONE 'America/El_Salvador')::time, coalesce(k.numero_boleta, k.id::text),
         CASE WHEN k.metadata->>'que' = 'ANULAR' THEN k.monto
              ELSE abs(k.monto - (k.metadata->>'monto_nuevo')::numeric) END,
         format('%s «%s» de $%s %s a las %s', initcap(lower(k.tipo)), k.concepto, to_char(k.monto, 'FM999990.00'),
                CASE k.metadata->>'que' WHEN 'ANULAR' THEN 'se anuló' ELSE format('se cambió a $%s', k.metadata->>'monto_nuevo') END,
                (to_char((k.updated_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (k.updated_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
    FROM mov_corregido k

  UNION ALL
  -- Un movimiento de la caja que cambió o desapareció después de anotarse,
  -- salvo que ya salga arriba como corregido por solicitud.
  SELECT 'movimiento_cambio', (h.observado_at AT TIME ZONE 'America/El_Salvador')::time, h.erp_movimiento_id::text,
         CASE h.cambio WHEN 'DESAPARECIO' THEN h.monto_antes ELSE abs(h.monto_antes - h.monto_despues) END,
         CASE h.cambio
           WHEN 'DESAPARECIO' THEN format('El movimiento «%s» de $%s desapareció de la caja; se vio a las %s',
                 h.concepto_antes, to_char(h.monto_antes, 'FM999990.00'), (to_char((h.observado_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (h.observado_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
           ELSE format('El movimiento «%s» cambió de $%s a $%s; se vio a las %s', coalesce(h.concepto_despues, h.concepto_antes),
                 to_char(h.monto_antes, 'FM999990.00'), to_char(h.monto_despues, 'FM999990.00'), (to_char((h.observado_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (h.observado_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END)) END
    FROM c JOIN public.cortes_caja_movimientos_historial h
      ON h.branch_id = c.branch_id AND h.fecha = c.fecha AND h.cambio IN ('DESAPARECIO', 'EDITADO')
     AND (h.observado_at AT TIME ZONE 'America/El_Salvador')::time > c.desde
   WHERE NOT EXISTS (SELECT 1 FROM mov_corregido k WHERE k.erp_movimiento_id::text = h.erp_movimiento_id::text)

  UNION ALL
  -- La misma boleta anotada dos veces en el día, según el juez único.
  SELECT 'boleta_repetida', (b.registrado_at AT TIME ZONE 'America/El_Salvador')::time, b.numero_boleta, b.monto,
         format('La boleta %s de $%s está anotada dos veces: a las %s y a las %s', b.numero_boleta,
                to_char(b.monto, 'FM999990.00'), (to_char((a.registrado_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (a.registrado_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END), (to_char((b.registrado_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (b.registrado_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
    FROM c
    JOIN public.caja_movimientos_portal a ON a.branch_id = c.branch_id AND a.fecha = c.fecha
     AND a.anulado_at IS NULL AND nullif(trim(a.numero_boleta), '') IS NOT NULL
    JOIN public.caja_movimientos_portal b ON b.branch_id = a.branch_id AND b.fecha = a.fecha
     AND b.anulado_at IS NULL AND b.numero_boleta = a.numero_boleta AND b.id > a.id
     AND public.caja_misma_operacion_de_boleta(a.tipo_codigo, a.forma_pago, a.monto,
                                               b.tipo_codigo, b.forma_pago, b.monto, NULL, NULL)

  UNION ALL
  -- Un movimiento del turno sin boleta cuando su tipo la pide.
  SELECT 'sin_boleta', (m.registrado_at AT TIME ZONE 'America/El_Salvador')::time, m.id::text, m.monto,
         format('%s «%s» de $%s, de las %s, no tiene número de boleta', initcap(lower(m.tipo)), m.concepto,
                to_char(m.monto, 'FM999990.00'), (to_char((m.registrado_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (m.registrado_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
    FROM c JOIN public.caja_movimientos_portal m
      ON m.branch_id = c.branch_id AND m.fecha = c.fecha AND m.anulado_at IS NULL
     AND nullif(trim(m.numero_boleta), '') IS NULL
     AND (m.registrado_at AT TIME ZONE 'America/El_Salvador')::time > c.desde AND (m.registrado_at AT TIME ZONE 'America/El_Salvador')::time <= c.hora
    JOIN public.caja_tipos_movimiento t ON t.codigo = m.tipo_codigo AND t.pide_boleta

  UNION ALL
  -- Efectivo que este corte cuenta y se cobró en otro (dato guardado).
  SELECT 'otro_corte', c.hora, NULL, c.efectivo_otro_corte,
         format('Este corte tiene $%s cobrados en otro corte', to_char(abs(c.efectivo_otro_corte), 'FM999990.00'))
    FROM c WHERE coalesce(c.efectivo_otro_corte, 0) <> 0

  UNION ALL
  -- Una preventa del día cobrada en el kiosco que no terminó de cerrarse.
  SELECT 'kiosco', (k.created_at AT TIME ZONE 'America/El_Salvador')::time, coalesce(k.numero::text, k.id::text), k.total,
         format('El cobro de la preventa de $%s, de las %s, quedó %s', to_char(k.total, 'FM999990.00'),
                (to_char((k.created_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (k.created_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END),
                CASE k.estado WHEN 'incierta' THEN 'sin confirmar' ELSE 'sin terminar' END)
    FROM c JOIN public.cobro_kiosco_cobros k
      ON k.branch_id = c.branch_id AND k.estado IN ('incierta', 'finalizando')
     AND (k.created_at AT TIME ZONE 'America/El_Salvador')::date = c.fecha

  UNION ALL
  -- Un vale del día que no se llegó a anotar en la caja.
  SELECT 'vale_sin_anotar', (v.created_at AT TIME ZONE 'America/El_Salvador')::time, v.id::text, v.monto,
         format('El vale de $%s, de las %s, no se anotó en la caja', to_char(v.monto, 'FM999990.00'), (to_char((v.created_at AT TIME ZONE 'America/El_Salvador'), 'FMHH12:MI') || CASE WHEN extract(hour FROM (v.created_at AT TIME ZONE 'America/El_Salvador')) < 12 THEN ' a. m.' ELSE ' p. m.' END))
    FROM c JOIN public.caja_vales_portal v
      ON v.branch_id = c.branch_id AND v.fecha = c.fecha AND v.estado <> 'CERRADO'
)
-- Sólo lo que mueve el efectivo en la MISMA cantidad que la diferencia (±$0.01;
-- decisión del usuario, 2026-12-17: «pocos cortes, pero siempre acertada»), y
-- el mismo hecho una sola vez: un abono corregido también aparece como abono
-- anulado y como movimiento que desapareció de la caja; queda el más claro.
, filtradas AS (
  SELECT DISTINCT ON (q.clave) q.*
    FROM (SELECT p.*,
                 CASE WHEN p.tipo IN ('abono_corregido', 'abono_anulado')
                        OR (p.tipo = 'movimiento_cambio' AND p.texto ILIKE '%abono%')
                      THEN 'abono:' || round(abs(p.monto), 2)
                      WHEN p.tipo IN ('venta_del_monto', 'anulada_despues', 'forma_de_pago')
                      THEN 'venta:' || p.documento
                      ELSE p.tipo || ':' || coalesce(p.documento, '') END AS clave,
                 CASE p.tipo WHEN 'abono_corregido' THEN 1 WHEN 'abono_anulado' THEN 2
                             WHEN 'movimiento_corregido' THEN 1 WHEN 'movimiento_cambio' THEN 3
                             WHEN 'venta_del_monto' THEN 3 ELSE 1 END AS prio
            FROM pistas p CROSS JOIN c
           WHERE p.tipo = 'otro_corte'
              OR (abs(c.dif) >= 0.01 AND abs(abs(p.monto) - abs(c.dif)) <= 0.01)) q
   ORDER BY q.clave, q.prio
)
SELECT coalesce(json_agg(json_build_object('tipo', f.tipo, 'hora', f.hora, 'documento', f.documento,
                                           'monto', f.monto, 'texto', f.texto) ORDER BY f.hora NULLS LAST), '[]'::json)
  FROM filtradas f;
$$;
REVOKE EXECUTE ON FUNCTION public.pistas_de_la_diferencia(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pistas_de_la_diferencia(bigint) TO authenticated, service_role;

COMMENT ON FUNCTION public.pistas_de_la_diferencia(bigint, integer) IS
  'Pistas por el número del corte en la caja. NULL = el corte todavía no está en cortes_caja o el RLS no deja verlo; [] = no hay pistas.';
