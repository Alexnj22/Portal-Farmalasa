-- Cerrar a mano una promoción que se agotó (2026-12-22). Hasta hoy sólo la
-- cerraba el ciclo diario: por fecha, o por lote si tenía lote cargado. No avisa
-- a nadie. Una cerrada así se puede reactivar si no tenía lote cargado.
SET lock_timeout = '5s';

CREATE FUNCTION public.finalizar_promocion(p_id bigint, p_nota text DEFAULT NULL, p_actor uuid DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_actor uuid := public.auth_employee_id();
  v_promo public.promociones%ROWTYPE;
  v_r     public.promocion_renglon%ROWTYPE;
  v_n     int := 0;
BEGIN
  -- Con sesión manda el permiso. Sin sesión sólo llega el servidor, y dice quién.
  IF auth.uid() IS NOT NULL THEN
    IF v_actor IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
    IF NOT public.auth_has_module_permission('promociones', 'can_edit') THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: se requiere editar en Promociones';
    END IF;
  ELSE
    v_actor := p_actor;
    IF v_actor IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  END IF;

  SELECT * INTO v_promo FROM public.promociones WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_EXISTE: la promoción % no existe', p_id; END IF;
  IF v_promo.tipo <> 'producto' THEN
    RAISE EXCEPTION 'ES_DE_LABORATORIO: una promoción por laboratorio se cierra al terminar su mes';
  END IF;
  IF v_promo.estado <> 'activa' THEN
    RETURN json_build_object('id', p_id, 'estado', v_promo.estado, 'sin_cambio', true);
  END IF;

  FOR v_r IN SELECT * FROM public.promocion_renglon
              WHERE promocion_id = p_id AND estado = 'abierto' ORDER BY id FOR UPDATE LOOP
    UPDATE public.promocion_renglon
       SET estado = 'cerrado', cerrado_at = now(), cerrado_motivo = 'lote_agotado', updated_at = now()
     WHERE id = v_r.id;
    INSERT INTO public.promocion_historial (promocion_id, renglon_id, evento, valor_antes, valor_despues, actor, nota)
    VALUES (p_id, v_r.id, 'cerrado_lote_agotado', 'abierto', 'cerrado', v_actor, nullif(btrim(p_nota), ''));
    v_n := v_n + 1;
  END LOOP;

  UPDATE public.promociones SET estado = 'finalizada', updated_at = now() WHERE id = p_id;
  INSERT INTO public.promocion_historial (promocion_id, evento, valor_antes, valor_despues, actor, nota)
  VALUES (p_id, 'finalizada', 'activa', 'finalizada', v_actor, 'agotada, cerrada a mano');
  RETURN json_build_object('id', p_id, 'estado', 'finalizada', 'cerrados', v_n);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.finalizar_promocion(bigint, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalizar_promocion(bigint, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reactivar_promocion(p_id bigint, p_fin date)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_actor      uuid := public.auth_employee_id();
    v_promo      public.promociones%ROWTYPE;
    v_r          public.promocion_renglon%ROWTYPE;
    v_extendidos int := 0;
    v_agotados   int := 0;
BEGIN
    IF v_actor IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
    IF NOT public.auth_has_module_permission('promociones','can_edit') THEN
        RAISE EXCEPTION 'PERMISSION_DENIED: se requiere editar en Promociones';
    END IF;
    IF p_fin IS NULL THEN RAISE EXCEPTION 'FECHA_REQUERIDA: hasta cuándo'; END IF;
    -- Con una fecha pasada, el ciclo diario la volvería a cerrar a la mañana.
    IF p_fin < (now() AT TIME ZONE 'America/El_Salvador')::date THEN
        RAISE EXCEPTION 'FECHA_PASADA: el fin tiene que ser hoy o después';
    END IF;

    SELECT * INTO v_promo FROM public.promociones WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NO_EXISTE: la promoción % no existe', p_id; END IF;
    IF v_promo.tipo = 'laboratorio' THEN
        RAISE EXCEPTION 'ES_DE_LABORATORIO: una promoción por laboratorio vive por mes; se duplica para el mes siguiente';
    END IF;

    FOR v_r IN SELECT * FROM public.promocion_renglon
                WHERE promocion_id = p_id ORDER BY id FOR UPDATE
    LOOP
        -- Con lote cargado se salta: ya no queda. Sin lote, la cerró una persona
        -- como agotada y ésa sí se reabre.
        IF v_r.estado = 'cerrado' AND v_r.cerrado_motivo = 'lote_agotado' AND v_r.lote_total IS NOT NULL THEN
            v_agotados := v_agotados + 1;
            CONTINUE;
        END IF;
        IF p_fin < v_r.inicio THEN
            RAISE EXCEPTION 'FECHA_INVALIDA: el fin no puede ser antes del inicio (%)', v_r.inicio;
        END IF;

        UPDATE public.promocion_renglon
           SET fin            = p_fin,
               estado         = 'abierto',
               cerrado_at     = NULL,
               cerrado_motivo = NULL,
               updated_at     = now()
         WHERE id = v_r.id;

        PERFORM public.promocion_log(
            p_id, v_r.id, NULL, 'extendido', v_r.fin::text, p_fin::text, 'reactivada');
        v_extendidos := v_extendidos + 1;
    END LOOP;

    IF v_extendidos = 0 THEN
        RAISE EXCEPTION 'NADA_QUE_REABRIR: todos sus productos cerraron porque se vendió el lote';
    END IF;

    UPDATE public.promociones
       SET estado = 'activa', updated_at = now()
     WHERE id = p_id AND estado = 'finalizada';

    RETURN json_build_object('id', p_id, 'extendidos', v_extendidos, 'agotados', v_agotados, 'fin', p_fin);
END;
$function$;
