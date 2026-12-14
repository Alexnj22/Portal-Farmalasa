SET lock_timeout = '5s';
-- Auditoría de la cadena de asistencia (2026-12-14), antes del arranque del
-- 1-ene. La base está en UTC: desde las 6 p. m. de El Salvador CURRENT_DATE ya
-- es MAÑANA. kiosco_marcar buscaba vacaciones/incapacidad/permiso/suspensión
-- y el llamado de vuelta con CURRENT_DATE, así que quien salía a las 8 p. m. y
-- empezaba vacaciones al día siguiente recibía EVENTO_ACTIVO y no podía marcar
-- su salida. Ahora usa la fecha local, como kiosco_identificar (v_hoy).
-- kiosco_cubre_empleado: misma corrección en la ventana de coberturas.
-- Y las marcas que van a revisión de Talento Humano llevan su motivo en
-- palabras (`skipReason`), que es lo que Auditoría de tiempos muestra.

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_marcar(uuid,uuid,uuid,text,jsonb,timestamptz)'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$    v_min         numeric;
BEGIN$q$,
     $q$    v_min         numeric;
    v_hoy         date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN$q$),
    ($q$       AND ev.date <= CURRENT_DATE
       AND coalesce(ev.metadata->>'endDate', ev.date::text) >= CURRENT_DATE::text$q$,
     $q$       AND ev.date <= v_hoy
       AND coalesce(ev.metadata->>'endDate', ev.date::text) >= v_hoy::text$q$),
    ($q$               AND recall.date = CURRENT_DATE)$q$,
     $q$               AND recall.date = v_hoy)$q$),
    ($q$        v_detalles := v_detalles || jsonb_build_object('sinIdentificacionServidor', true, 'pendingHRReview', true);$q$,
     $q$        v_detalles := v_detalles || jsonb_build_object('sinIdentificacionServidor', true, 'pendingHRReview', true)
                    || CASE WHEN v_detalles ? 'skipReason' THEN '{}'::jsonb
                            ELSE jsonb_build_object('skipReason', 'Marcada sin internet: no se pudo confirmar el carné') END;$q$),
    ($q$           OR coalesce(v_detalles ->> 'pendingVerification', '') NOT IN ('', 'false', '0') THEN
            v_detalles := v_detalles || jsonb_build_object('sinAutorizacionServidor', true, 'pendingHRReview', true);$q$,
     $q$           OR coalesce(v_detalles ->> 'pendingVerification', '') NOT IN ('', 'false', '0') THEN
            v_detalles := v_detalles || jsonb_build_object('sinAutorizacionServidor', true, 'pendingHRReview', true)
                    || CASE WHEN v_detalles ? 'skipReason' THEN '{}'::jsonb
                            ELSE jsonb_build_object('skipReason', 'Sin código de autorización') END;$q$),
    ($q$        ELSE
            v_detalles := v_detalles || jsonb_build_object('sinAutorizacionServidor', true, 'pendingHRReview', true);
        END IF;$q$,
     $q$        ELSE
            v_detalles := v_detalles || jsonb_build_object('sinAutorizacionServidor', true, 'pendingHRReview', true)
                    || CASE WHEN v_detalles ? 'skipReason' THEN '{}'::jsonb
                            ELSE jsonb_build_object('skipReason', 'Sin código de autorización') END;
        END IF;$q$)
  ) v(viejo, nuevo) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> 1 THEN
      RAISE EXCEPTION 'kiosco_marcar no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  IF v_def ~* 'current_date' THEN RAISE EXCEPTION 'kiosco_marcar todavía usa CURRENT_DATE'; END IF;
  EXECUTE v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.kiosco_cubre_empleado(uuid,bigint)'::regprocedure);
  v_viejo text := $q$sc.week_start_date >= (CURRENT_DATE - INTERVAL '7 days')$q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_viejo, ''))) / length(v_viejo) <> 1 THEN
    RAISE EXCEPTION 'kiosco_cubre_empleado no tiene el trozo esperado, no se toca';
  END IF;
  EXECUTE replace(v_def, v_viejo, $q$sc.week_start_date >= ((now() AT TIME ZONE 'America/El_Salvador')::date - 7)$q$);
END $$;
