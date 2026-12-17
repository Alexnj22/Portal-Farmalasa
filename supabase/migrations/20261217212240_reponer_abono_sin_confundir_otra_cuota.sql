SET lock_timeout = '5s';

-- Reponer un abono corregido sin confundirlo con otra cuota y sin contarlo dos
-- veces en el corte (revisión del 2026-12-17).
--
-- 1. `repone_id`: la fila de `creditos_abonos_portal` que anotó una reposición
--    lleva el id de su pendiente. Con el índice único, anotarla dos veces (un
--    reintento después de un fallo al marcar) choca en vez de sumar el cobro
--    otra vez en `cobros_portal_efectivo`. Y el reintento la reconoce como
--    suya: los demás abonos anotados del crédito no pueden ser la reposición.
ALTER TABLE public.creditos_abonos_portal
    ADD COLUMN IF NOT EXISTS repone_id bigint
    REFERENCES public.creditos_abonos_por_reponer(id);
CREATE UNIQUE INDEX IF NOT EXISTS creditos_abonos_portal_repone_uq
    ON public.creditos_abonos_portal (repone_id);

-- 2. El aviso: no sale si el abono ya entró y sólo falta anotarlo, y cuando
--    hay más de un candidato no pide «abonarlo a mano» (serían dos abonos):
--    pide revisar.
CREATE OR REPLACE FUNCTION public.avisar_abonos_por_reponer()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    r       record;
    v_dest  uuid[];
    v_n     integer := 0;
BEGIN
    FOR r IN
        SELECT p.id, p.branch_id, p.credito_erp, p.monto, p.forma, p.ultimo_error,
               p.datos->>'cliente' AS cliente, b.name AS sala
          FROM public.creditos_abonos_por_reponer p
          LEFT JOIN public.branches b ON b.id = p.branch_id
         WHERE p.repuesto_at IS NULL AND p.avisado_at IS NULL
           AND p.created_at < now() - interval '30 minutes'
           -- Ya entró en la caja y sólo falta anotarlo: lo termina el reintento.
           AND p.erp_abono_id IS NULL
         ORDER BY p.created_at
           FOR UPDATE OF p SKIP LOCKED
    LOOP
        IF v_dest IS NULL THEN
            SELECT coalesce(array_agg(DISTINCT e.id), '{}') INTO v_dest
              FROM public.employees e
             WHERE e.status = 'ACTIVO' AND coalesce(e.tipo_ficha, 'empleado') = 'empleado'
               AND EXISTS (SELECT 1 FROM public.role_permissions rp
                            WHERE rp.role_id = ANY (public.roles_efectivos_de(e.id))
                              AND rp.module_key = 'requests_cuentas_por_cobrar'
                              AND rp.can_approve);
        END IF;
        IF coalesce(array_length(v_dest, 1), 0) > 0 THEN
            PERFORM public.notify_employees(
                v_dest, 'SYSTEM',
                CASE WHEN r.ultimo_error LIKE 'Hay más de un abono%'
                     THEN 'Revisa un abono corregido en ' || coalesce(r.sala, 'una sucursal')
                     ELSE 'Un abono corregido no entró en ' || coalesce(r.sala, 'una sucursal') END,
                'Crédito n.º ' || r.credito_erp || coalesce(' de ' || nullif(r.cliente, ''), '')
                  || CASE WHEN r.ultimo_error LIKE 'Hay más de un abono%'
                     THEN ': se borró el abono viejo y en la caja hay más de un abono de $'
                          || to_char(r.monto, 'FM999,990.00') || ' (' || r.forma || ') que podría ser el nuevo. '
                          || 'Revisa en la caja si el nuevo ya entró antes de abonar nada.'
                     ELSE ': se borró el abono viejo y el nuevo de $' || to_char(r.monto, 'FM999,990.00')
                          || ' (' || r.forma || ') no entró. El crédito quedó debiendo de más. '
                          || 'Hay que abonarlo a mano en la caja.' END,
                '/cuentas-por-cobrar',
                jsonb_build_object('origen', 'abono-por-reponer', 'por_reponer_id', r.id,
                                   'credito', r.credito_erp, 'monto', r.monto),
                true, r.branch_id);
            -- Se marca sólo si se mandó: sin nadie a quien avisar, se vuelve a
            -- intentar en la próxima vuelta en vez de quedar «avisado» en falso.
            UPDATE public.creditos_abonos_por_reponer SET avisado_at = now() WHERE id = r.id;
            v_n := v_n + 1;
        END IF;
    END LOOP;
    RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.avisar_abonos_por_reponer() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.avisar_abonos_por_reponer() TO service_role;
