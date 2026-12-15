SET lock_timeout = '5s';

-- La lista del personal para marcar sin internet (decisión del usuario,
-- 2026-12-15): el kiosco la guarda y reconoce el carné sin red. Sólo nombre,
-- foto y una HUELLA del carné; nunca el PIN, el código ni contraseñas. Todo lo
-- marcado sin red entra por la cola (p_momento) y va a revisión de Talento
-- Humano (sinIdentificacionServidor + pendingHRReview + recuperadoDeCola).
--
-- huella = sha256hex(sal || '|' || sha256hex(carné normalizado))
--   normalizado = MAYÚSCULAS y sin ningún espacio (igual que kiosco_identificar).
--   El sha256 de adentro es el mismo que guarda carnes_temporales.secreto_hash,
--   así que el carné de papel del día también tiene huella.
-- sal = sha256hex(hash del token del equipo || '|sin-red'): una por equipo, y
-- cambia sola al re-vincularlo. Un equipo dado de baja no recibe la lista.
--
-- Aviso aceptado por el usuario: el PIN sale del número de empleado, así que
-- quien tenga la lista y la sal podría probar números. Es el mismo riesgo del
-- carné de hoy; la sal sólo evita que la lista sirva en otro equipo.

CREATE OR REPLACE FUNCTION public.kiosco_personal_sin_red(p_device_id uuid, p_device_token uuid)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_branch bigint;
  v_sal    text;
  v_hoy    date := (now() AT TIME ZONE 'America/El_Salvador')::date;
BEGIN
  v_branch := public.kiosco_sucursal(p_device_id, p_device_token);
  IF v_branch IS NULL THEN
    RAISE EXCEPTION 'KIOSK_DEVICE_INVALID';
  END IF;

  SELECT encode(extensions.digest(coalesce(kd.device_token_hash, kd.device_token::text) || '|sin-red', 'sha256'), 'hex')
    INTO v_sal
    FROM public.kiosk_devices kd WHERE kd.id = p_device_id;

  RETURN json_build_object(
    'branch_id', v_branch,
    'sal', v_sal,
    'generado_at', now(),
    'personas', coalesce((
      SELECT json_agg(json_build_object(
               'id', e.id,
               'nombre', coalesce(e.nombre_corto, e.name),
               'foto', nullif(e.photo_url, ''),
               'huellas', h.huellas) ORDER BY coalesce(e.nombre_corto, e.name))
        FROM public.employees e
        CROSS JOIN LATERAL (
          SELECT coalesce(json_agg(encode(extensions.digest(v_sal || '|' || s.secreto, 'sha256'), 'hex')), '[]'::json) AS huellas
            FROM (
              SELECT encode(extensions.digest(upper(regexp_replace(e.kiosk_pin, '\s', '', 'g')), 'sha256'), 'hex') AS secreto
               WHERE btrim(coalesce(e.kiosk_pin, '')) <> ''
              UNION
              SELECT ct.secreto_hash FROM public.carnes_temporales ct
               WHERE ct.employee_id = e.id AND ct.anulado_el IS NULL AND ct.vence_el > now()
            ) s
        ) h
       WHERE public.kiosco_cubre_empleado(e.id, v_branch)
         AND NOT public.employee_esta_bloqueado(e.id)
         AND NOT public.esta_suspendido(e.id, v_hoy)
    ), '[]'::json));
END $$;

REVOKE EXECUTE ON FUNCTION public.kiosco_personal_sin_red(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.kiosco_personal_sin_red(uuid, uuid) TO anon, authenticated, service_role;
