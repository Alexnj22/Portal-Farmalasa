SET lock_timeout = '5s';

-- Un abono corregido que se borró en la caja y cuyo reemplazo todavía no entró
-- (2026-12-17, usuario: «¿cómo se regula para que no pase eso?»). La caja no
-- tiene «restaurar»: si el abono nuevo falla después de borrar el viejo, el
-- crédito queda debiendo de más. Esta fila lo guarda para que `sync-creditos`
-- lo reintente cada 10 minutos. A los 30 se avisa a quien aprueba que hay que
-- abonarlo a mano, y desde ahí el portal deja de abonar: sólo mira si alguien
-- ya lo hizo, para cerrar el pendiente. Así nunca abonan los dos.
CREATE TABLE IF NOT EXISTS public.creditos_abonos_por_reponer (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at         timestamptz NOT NULL DEFAULT now(),
    solicitud_id       uuid,
    branch_id          integer NOT NULL REFERENCES public.branches(id),
    credito_erp        text NOT NULL,
    monto              numeric(12,2) NOT NULL CHECK (monto > 0),
    forma              text NOT NULL,
    documento          text,
    -- Los abonos que la caja tenía JUSTO después de borrar el viejo: el
    -- reemplazo es el que aparezca fuera de esta lista con el mismo monto.
    -- Es lo que impide abonar dos veces si un intento sí entró y no contestó.
    ids_tras_borrar    text[] NOT NULL DEFAULT '{}',
    -- Lo necesario para anotar la fila nueva en creditos_abonos_portal.
    datos              jsonb NOT NULL DEFAULT '{}'::jsonb,
    intentos           integer NOT NULL DEFAULT 0,
    ultimo_intento_at  timestamptz,
    ultimo_error       text,
    repuesto_at        timestamptz,
    erp_abono_id       text,
    avisado_at         timestamptz
);
CREATE INDEX IF NOT EXISTS creditos_abonos_por_reponer_branch_idx
    ON public.creditos_abonos_por_reponer (branch_id);
CREATE INDEX IF NOT EXISTS creditos_abonos_por_reponer_pendientes_idx
    ON public.creditos_abonos_por_reponer (created_at) WHERE repuesto_at IS NULL;

ALTER TABLE public.creditos_abonos_por_reponer ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.creditos_abonos_por_reponer FROM anon;
-- Leer: quien ve Cuentas por cobrar. Escribir: sólo las funciones (service_role).
DROP POLICY IF EXISTS creditos_abonos_por_reponer_select ON public.creditos_abonos_por_reponer;
CREATE POLICY creditos_abonos_por_reponer_select ON public.creditos_abonos_por_reponer
    FOR SELECT TO authenticated
    USING ((SELECT public.auth_has_module_permission('cuentas_por_cobrar', 'can_view')));

-- Avisa UNA vez, a quien aprueba correcciones de abonos, lo que lleva más de
-- 30 minutos sin reponerse. La llama `sync-creditos` al final de su vuelta.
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
                'Un abono corregido no entró en ' || coalesce(r.sala, 'una sucursal'),
                'Crédito n.º ' || r.credito_erp || coalesce(' de ' || nullif(r.cliente, ''), '')
                  || ': se borró el abono viejo y el nuevo de $' || to_char(r.monto, 'FM999,990.00')
                  || ' (' || r.forma || ') no entró. El crédito quedó debiendo de más. '
                  || 'Hay que abonarlo a mano en la caja.',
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
