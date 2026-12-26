SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.asentar_diferencias_corte(p_ids bigint[], p_ref text, p_abono_ids bigint[] DEFAULT '{}'::bigint[])
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_ids    bigint[] := coalesce(p_ids, '{}');
    v_abs    bigint[] := coalesce(p_abono_ids, '{}');
    v_signos integer;
    v_salas  integer;
    v_scope  text := (SELECT auth_module_scope('cortes_caja'));
    v_rama   bigint := (SELECT auth_employee_branch_id());
BEGIN
    IF NOT (SELECT auth_has_module_permission('cortes_caja_resolver', 'can_view')) THEN
        RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    IF cardinality(v_ids) = 0 AND cardinality(v_abs) = 0 THEN
        RAISE EXCEPTION 'No hay nada que registrar.';
    END IF;
    IF p_ref IS NULL OR btrim(p_ref) = '' THEN
        RAISE EXCEPTION 'Falta el numero con que quedo el ingreso o el vale.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.cortes_caja_diferencias d
                WHERE d.id = ANY(v_ids) AND v_scope IS DISTINCT FROM 'ALL'
                  AND d.branch_id IS DISTINCT FROM v_rama)
       OR EXISTS (SELECT 1 FROM public.cortes_caja_diferencia_abonos a
                   WHERE a.id = ANY(v_abs) AND v_scope IS DISTINCT FROM 'ALL'
                     AND a.branch_id IS DISTINCT FROM v_rama) THEN
        RAISE EXCEPTION 'FORBIDDEN';
    END IF;

    -- Se apartan las filas antes de revisarlas: sin esto, dos personas que
    -- anotan lo mismo a la vez pasan las dos y un numero pisa al otro. En
    -- orden de id, para que dos listas cruzadas no se esperen entre si.
    PERFORM 1 FROM public.cortes_caja_diferencias d
      WHERE d.id = ANY(v_ids) ORDER BY d.id FOR UPDATE;
    PERFORM 1 FROM public.cortes_caja_diferencia_abonos a
      WHERE a.id = ANY(v_abs) ORDER BY a.id FOR UPDATE;

    IF EXISTS (SELECT 1 FROM public.cortes_caja_diferencias d
                WHERE d.id = ANY(v_ids) AND (d.anulada_at IS NOT NULL OR d.asentado_at IS NOT NULL))
       OR EXISTS (SELECT 1 FROM public.cortes_caja_diferencia_abonos a
                   WHERE a.id = ANY(v_abs) AND (a.anulada_at IS NOT NULL OR a.asentado_at IS NOT NULL)) THEN
        RAISE EXCEPTION 'Alguna ya estaba registrada o anulada. Hay que cargar la lista de nuevo.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.cortes_caja_diferencias d
                WHERE d.id = ANY(v_ids) AND d.via = 'JUSTIFICA') THEN
        RAISE EXCEPTION 'Una diferencia justificada no mueve dinero: no va en el ingreso.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.cortes_caja_diferencias d
                WHERE d.id = ANY(v_ids) AND d.via = 'REPONE') THEN
        RAISE EXCEPTION 'Un faltante con responsables se registra por sus abonos, no entero.';
    END IF;

    -- Un abono ENTRA (signo -1, como el faltante que repone); un retiro SALE.
    SELECT count(DISTINCT s), count(DISTINCT b) INTO v_signos, v_salas FROM (
        SELECT sign(d.monto) s, d.branch_id b FROM public.cortes_caja_diferencias d WHERE d.id = ANY(v_ids)
        UNION ALL
        SELECT -1, a.branch_id FROM public.cortes_caja_diferencia_abonos a WHERE a.id = ANY(v_abs)
    ) x;

    IF v_signos > 1 THEN
        RAISE EXCEPTION 'No se pueden juntar faltantes y sobrantes: son dos documentos distintos.';
    END IF;
    IF v_salas > 1 THEN
        RAISE EXCEPTION 'No se pueden juntar diferencias de dos sucursales: cada caja lleva su propio movimiento.';
    END IF;

    UPDATE public.cortes_caja_diferencias d SET
        asentado_at = now(), asentado_por = (SELECT auth_employee_id()),
        asentado_ref = btrim(p_ref), updated_at = now()
    WHERE d.id = ANY(v_ids);

    UPDATE public.cortes_caja_diferencia_abonos a SET
        asentado_at = now(), asentado_por = (SELECT auth_employee_id()),
        asentado_ref = btrim(p_ref)
    WHERE a.id = ANY(v_abs);

    INSERT INTO public.cortes_caja_eventos (corte_id, accion, motivo, employee_id)
    SELECT DISTINCT x.corte_id, 'ASENTAR', btrim(p_ref), (SELECT auth_employee_id())
      FROM (SELECT d.corte_id FROM public.cortes_caja_diferencias d WHERE d.id = ANY(v_ids)
            UNION
            SELECT d.corte_id FROM public.cortes_caja_diferencia_abonos a
              JOIN public.cortes_caja_diferencias d ON d.id = a.diferencia_id
             WHERE a.id = ANY(v_abs)) x;

    RETURN json_build_object('diferencias', cardinality(v_ids), 'abonos', cardinality(v_abs));
END;
$function$;
