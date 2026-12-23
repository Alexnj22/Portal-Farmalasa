-- La reserva dice si la cuenta de su cliente tiene el DUI por confirmar
-- (2026-12-22), para ofrecer «DUI visto» al entregar.
-- Quién lo ve lo decide la propia función (`reserva_puede_manejar`), así que
-- también le llega a quien cubre otra sucursal.
-- Parte de la definición VIVA y repetirlo no cambia nada.
SET lock_timeout = '5s';

DO $mig$
DECLARE
  v_def text := pg_get_functiondef('public.reservas_de_sucursal(bigint,boolean)'::regprocedure);
  v_ancla text := $a$      'vendida_aparte', va.j,$a$;
  v_nuevo text := $n$      'vendida_aparte', va.j,
      'cuenta_por_confirmar', (SELECT jsonb_build_object('customer_id', k.customer_id, 'dui_declarado', k.dui_declarado, 'telefono', k.telefono)
                                 FROM public.app_cuentas_por_confirmar k
                                WHERE k.customer_id = r.customer_id AND k.estado = 'por_confirmar' AND k.dui_declarado IS NOT NULL),$n$;
  v_veces int;
BEGIN
  IF position('cuenta_por_confirmar' IN v_def) > 0 THEN
    RAISE NOTICE 'reservas_de_sucursal ya trae cuenta_por_confirmar';
    RETURN;
  END IF;
  IF to_regclass('public.app_cuentas_por_confirmar') IS NULL THEN
    RAISE EXCEPTION 'Falta registro_completo.sql: no existe app_cuentas_por_confirmar';
  END IF;
  v_veces := (length(v_def) - length(replace(v_def, v_ancla, ''))) / length(v_ancla);
  IF v_veces <> 1 THEN
    RAISE EXCEPTION 'reservas_de_sucursal cambió: el punto a editar aparece % veces', v_veces;
  END IF;
  EXECUTE replace(v_def, v_ancla, v_nuevo);
END $mig$;
