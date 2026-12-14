SET lock_timeout = '5s';

-- El carné del jefe autoriza en el kiosco (decisión del usuario, 2026-12-14).
-- Además del código de la hora, vale escanear:
--   · a un dependiente: el carné de un Jefe/a o Subjefe/a de Sala de esa
--     sucursal, o el de un administrador (2, 3, 11, 13);
--   · a un jefe o subjefe: sólo el de un administrador.
-- Nadie se autoriza a sí mismo. El usuario acepta que el carné sale del número
-- de empleado y se podría fabricar; por eso cada autorización con carné queda
-- en audit_logs (KIOSCO_AUTORIZADO_CON_CARNE) y sale en el resumen de Talento
-- Humano con el nombre de quien autorizó.

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.verify_kiosk_authorization(uuid,uuid,uuid,text)'::regprocedure);
  c1 constant text := $q$    v_who       TEXT    := NULL;$q$;
  c2 constant text := $q$    -- Sin PIN de jefe (2026-12-14): los PIN guardados salían del código
    -- público y cualquiera los podía calcular. Autoriza sólo el código de la hora.
$q$;
BEGIN
  IF v_def LIKE '%KIOSCO_AUTORIZADO_CON_CARNE%' THEN
    RAISE NOTICE 'verify_kiosk_authorization: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1
     OR (length(v_def) - length(replace(v_def, c2, ''))) / length(c2) <> 1 THEN
    RAISE EXCEPTION 'verify_kiosk_authorization: un trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$    v_who       TEXT    := NULL;
    v_aut_id    UUID;$q$);
  v_def := replace(v_def, c2, $q$    -- Sin PIN de jefe (2026-12-14): los PIN guardados salían del código
    -- público y cualquiera los podía calcular.
    -- El carné de quien puede autorizar (2026-12-14): de un jefe o subjefe de
    -- esta sucursal para un dependiente; de un administrador para cualquiera.
    IF NOT v_ok AND v_code <> '' THEN
        SELECT e.id, COALESCE(e.nombre_corto, e.name)
          INTO v_aut_id, v_who
          FROM public.employees e
         WHERE e.status = 'ACTIVO'
           AND e.id <> p_employee_id
           AND btrim(COALESCE(e.kiosk_pin, '')) <> ''
           AND upper(btrim(e.kiosk_pin)) = v_code
           AND NOT public.employee_esta_bloqueado(e.id)
           AND ((e.role_id IN (2, 3, 11, 13) OR e.secondary_role_id IN (2, 3, 11, 13))
             OR (NOT v_needs_su
                 AND (e.role_id IN (19, 20) OR e.secondary_role_id IN (19, 20))
                 AND public.kiosco_cubre_empleado(e.id, v_branch_id)))
         LIMIT 1;
        IF v_aut_id IS NOT NULL THEN
            v_ok     := true;
            v_method := 'CARNE';
            INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity, branch_id)
            VALUES (v_aut_id, v_who, 'KIOSCO_AUTORIZADO_CON_CARNE', p_employee_id::text,
                    jsonb_build_object('autorizo', v_aut_id, 'autorizo_nombre', v_who, 'empleado', p_employee_id,
                                       'empleado_nombre', (SELECT COALESCE(x.nombre_corto, x.name) FROM public.employees x WHERE x.id = p_employee_id),
                                       'device_id', p_device_id),
                    'KIOSK', 'INFO', v_branch_id);
        ELSE
            v_who := NULL;
        END IF;
    END IF;
$q$);
  EXECUTE v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.avisar_asistencia_de_ayer(boolean)'::regprocedure);
  c1 constant text := $q$  v_n_mirar int;$q$;
  c2 constant text := $q$  IF v_revisar + v_solas + v_ausen + v_n_mirar = 0 THEN$q$;
  c3 constant text := $q$  v_meta := jsonb_build_object('origen', 'asistencia-de-ayer', 'dia', v_ayer, 'por_revisar', v_revisar,$q$;
BEGIN
  IF v_def LIKE '%KIOSCO_AUTORIZADO_CON_CARNE%' THEN
    RAISE NOTICE 'avisar_asistencia_de_ayer: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1
     OR (length(v_def) - length(replace(v_def, c2, ''))) / length(c2) <> 1
     OR (length(v_def) - length(replace(v_def, c3, ''))) / length(c3) <> 1 THEN
    RAISE EXCEPTION 'avisar_asistencia_de_ayer: un trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$  v_n_mirar int;
  v_carne   jsonb;
  v_n_carne int;$q$);
  v_def := replace(v_def, c2, $q$  -- Autorizaciones con carné (2026-12-14): quién autorizó a quién.
  SELECT coalesce(jsonb_agg(jsonb_build_object('autorizo', l.details->>'autorizo_nombre',
                                               'empleado', l.details->>'empleado_nombre',
                                               'hora', to_char(l.created_at AT TIME ZONE 'America/El_Salvador', 'HH12:MI AM'))
                            ORDER BY l.created_at), '[]'::jsonb), count(*)
    INTO v_carne, v_n_carne
    FROM public.audit_logs l
   WHERE l.action = 'KIOSCO_AUTORIZADO_CON_CARNE'
     AND l.created_at >= v_desde AND l.created_at < v_hasta;

  IF v_revisar + v_solas + v_ausen + v_n_mirar + v_n_carne = 0 THEN$q$);
  v_def := replace(v_def, c3, $q$  IF v_n_carne > 0 THEN
    v_titulo := v_titulo || (v_n_carne || CASE WHEN v_n_carne = 1 THEN ' autorización con carné' ELSE ' autorizaciones con carné' END);
    v_lineas := v_lineas || (SELECT 'Con carné: ' || string_agg((c->>'autorizo') || ' autorizó a ' || (c->>'empleado') || ' (' || (c->>'hora') || ')', '; ') || '.'
                               FROM jsonb_array_elements(v_carne) c);
  END IF;

  v_meta := jsonb_build_object('origen', 'asistencia-de-ayer', 'dia', v_ayer, 'por_revisar', v_revisar, 'con_carne', v_carne,$q$);
  EXECUTE v_def;
END $$;
