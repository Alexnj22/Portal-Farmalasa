-- anular_salida_de_bolsa: no anula si la parte de la caja está sin confirmar
-- (Revisión, 2026-12-21). Partida de la definición VIVA (md5 f4227349681e3e1819096e03898f1ad2).
-- Una parte de la caja viva, sin número y que ya se intentó mandar puede haber
-- salido de la caja: anular la bolsa la dejaría huérfana y el reintento la
-- sacaría otra vez. Primero se confirma en Mi caja («Mandarlo a la caja», que
-- mira la caja antes de mandar), después se anula.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.anular_salida_de_bolsa(p_operacion_id bigint, p_motivo text)
 RETURNS bolsas_operaciones
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_oper  public.bolsas_operaciones;
    v_scope text := (SELECT auth_module_scope('bolsas'));
    v_caja  numeric;
BEGIN
    IF NOT (SELECT auth_can_edit_any(ARRAY['bolsas'])) THEN
        RAISE EXCEPTION 'FORBIDDEN';
    END IF;

    SELECT * INTO v_oper FROM public.bolsas_operaciones WHERE id = p_operacion_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Esa salida no existe.'; END IF;

    IF v_scope IS DISTINCT FROM 'ALL'
       AND v_oper.branch_id IS DISTINCT FROM (SELECT auth_employee_branch_id()) THEN
        RAISE EXCEPTION 'FORBIDDEN';
    END IF;

    SELECT c.monto INTO v_caja FROM public.caja_movimientos_portal c
     WHERE c.bolsa_operacion_id = p_operacion_id
       AND c.anulado_at IS NULL AND c.erp_movimiento_id IS NOT NULL
     LIMIT 1;
    IF v_caja IS NOT NULL THEN
        RAISE EXCEPTION 'Esta salida también sacó % de la caja: se anula entera pidiendo la corrección, y al aprobarse se anulan las dos partes.',
            to_char(v_caja, 'FM999,999,990.00');
    END IF;

    -- La parte de la caja sin confirmar: se mandó, la caja no contestó y no se
    -- sabe si la tiene.
    SELECT c.monto INTO v_caja FROM public.caja_movimientos_portal c
     WHERE c.bolsa_operacion_id = p_operacion_id
       AND c.anulado_at IS NULL AND c.erp_movimiento_id IS NULL
       AND c.envio_intentado_at IS NOT NULL
     LIMIT 1;
    IF v_caja IS NOT NULL THEN
        RAISE EXCEPTION 'No se sabe si los % de la caja de esta salida salieron. Primero mándala a la caja desde Mi caja, y después anúlala.',
            to_char(v_caja, 'FM999,999,990.00');
    END IF;

    RETURN public.bolsa_anular_operacion_nucleo(p_operacion_id, p_motivo, (SELECT auth_employee_id()));
END;
$function$;

