SET lock_timeout = '5s';

-- El resumen diario de Talento Humano pasa a `check-employee-doc-expiry`, que
-- junta el DUI con todos los demás documentos de cada persona (decisión del
-- usuario, 2026-12-17). Aquí queda sólo el aviso a cada persona por su DUI,
-- una vez por etapa. Sin esto, TH recibiría dos resúmenes cada día.
CREATE OR REPLACE FUNCTION public.avisar_dui_por_vencer(p_dias_antes integer DEFAULT 30)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_hoy        date := (now() AT TIME ZONE 'America/El_Salvador')::date;
    v_emp        record;
    v_etapa      text;
    v_avisados   int := 0;
    v_cuantos    int := 0;
BEGIN
    FOR v_emp IN
        SELECT e.id, e.name, e.dui_fecha_vencimiento AS vence
          FROM public.employees e
         WHERE e.status = 'ACTIVO'
           AND e.dui_fecha_vencimiento IS NOT NULL
           AND coalesce(e.tipo_ficha, 'empleado') <> 'tecnica'
           AND e.dui_fecha_vencimiento <= v_hoy + p_dias_antes
         ORDER BY e.dui_fecha_vencimiento
    LOOP
        v_etapa := CASE WHEN v_emp.vence < v_hoy THEN 'vencido' ELSE 'por_vencer' END;
        v_cuantos := v_cuantos + 1;

        -- Una vez por etapa y persona. Los avisos viejos cuentan: a quien ya se
        -- le dijo con un aviso no se le repite con una notificación.
        IF EXISTS (
            SELECT 1 FROM public.notifications n
             WHERE n.metadata->>'source' = 'dui-vencimiento'
               AND n.metadata->>'employee_id' = v_emp.id::text
               AND n.metadata->>'etapa' = v_etapa
        ) OR EXISTS (
            SELECT 1 FROM public.announcements a
             WHERE a.metadata->>'source' = 'dui-vencimiento'
               AND a.metadata->>'employee_id' = v_emp.id::text
               AND a.metadata->>'etapa' = v_etapa
        ) THEN
            CONTINUE;
        END IF;

        PERFORM public.notify_employees(
            ARRAY[v_emp.id],
            'DOCUMENT_EXPIRY',
            CASE WHEN v_etapa = 'vencido' THEN 'Tu DUI está vencido' ELSE 'Tu DUI está por vencer' END,
            CASE WHEN v_etapa = 'vencido'
                 THEN 'Tu DUI venció el ' || to_char(v_emp.vence, 'DD/MM/YYYY')
                      || '. Renuévalo y pásale el nuevo a Talento Humano para actualizar tu expediente.'
                 ELSE 'Tu DUI vence el ' || to_char(v_emp.vence, 'DD/MM/YYYY')
                      || '. Renuévalo antes de esa fecha y pásale el nuevo a Talento Humano.'
            END,
            NULL,
            jsonb_build_object('source', 'dui-vencimiento', 'employee_id', v_emp.id::text,
                               'etapa', v_etapa, 'vence_el', v_emp.vence::text),
            true);
        v_avisados := v_avisados + 1;
    END LOOP;

    RETURN json_build_object('ok', true, 'personas', v_cuantos, 'avisadas', v_avisados, 'resumen', false);
END;
$function$;
