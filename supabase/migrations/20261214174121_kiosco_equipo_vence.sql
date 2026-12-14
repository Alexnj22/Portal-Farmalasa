SET lock_timeout = '5s';
-- Vencimiento del equipo vinculado (hueco 3 de la auditoría de asistencia,
-- decisión del usuario 2026-12-14): el token vence a los 180 días de
-- vincularse y el equipo deja de servir tras 30 días sin uso. Los 30 días se
-- cuentan desde hoy para los equipos que ya existen (`vigencia_desde`), no
-- desde su last_active_at: nadie vence en Navidad. Se vuelve a vincular con
-- un ticket (kiosco_vincular_con_ticket). Freno: 'kiosco_token_vence'.
-- Cuenta como uso: kiosco_estado_equipo (al encender y cada hora),
-- kiosco_marcar y kiosco_caja_cola.

ALTER TABLE public.kiosk_devices
  ADD COLUMN IF NOT EXISTS token_vence_at timestamptz DEFAULT (now() + interval '180 days'),
  ADD COLUMN IF NOT EXISTS vigencia_desde timestamptz DEFAULT now();
UPDATE public.kiosk_devices
   SET token_vence_at = coalesce(token_vence_at, now() + interval '180 days'),
       vigencia_desde = coalesce(vigencia_desde, now());

INSERT INTO public.security_config (key, estado, nota) VALUES
  ('kiosco_token_vence', 'exigir', 'El equipo vinculado vence a los 180 días o tras 30 días sin uso; se vuelve a vincular con un ticket.')
ON CONFLICT (key) DO NOTHING;

-- La regla, en un sitio. Constantes visibles: 30 días sin uso.
CREATE OR REPLACE FUNCTION public.kiosco_vigente(p_vence timestamptz, p_desde timestamptz, p_ultimo timestamptz)
 RETURNS boolean LANGUAGE sql STABLE
 SET search_path = public, extensions AS $f$
  SELECT NOT public.sec_exige('kiosco_token_vence')
      OR (coalesce(p_vence, 'infinity'::timestamptz) > now()
          AND coalesce(greatest(p_ultimo, p_desde), now()) > now() - interval '30 days');
$f$;
REVOKE EXECUTE ON FUNCTION public.kiosco_vigente(timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosco_vigente(timestamptz, timestamptz, timestamptz) TO service_role;

-- Toda función que valida el token, además pide que el equipo esté vigente.
DO $$
DECLARE
  f record;
  v_def text;
  v_n int;
  c_patron constant text := 'public\.kiosco_token_ok\(((?:\w+\.)?)device_token_hash, (?:\w+\.)?device_token, p_device_token\)';
BEGIN
  FOR f IN SELECT p.oid FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('kiosco_sucursal', 'verify_kiosk_device', 'verify_kiosk_authorization',
                                'verify_kiosk_pin', 'get_kiosk_boot_payload', 'get_kiosk_coverage_employees') LOOP
    v_def := pg_get_functiondef(f.oid);
    SELECT count(*) INTO v_n FROM regexp_matches(v_def, c_patron, 'g');
    IF v_n <> 1 THEN
      RAISE EXCEPTION '% tiene % validaciones del token, se esperaba 1', f.oid::regprocedure, v_n;
    END IF;
    EXECUTE regexp_replace(v_def, c_patron,
      '\& AND public.kiosco_vigente(\1token_vence_at, \1vigencia_desde, \1last_active_at)');
  END LOOP;
END $$;

-- Al encender (y cada hora): el estado del equipo con su motivo, para que la
-- pantalla diga «Vuelve a vincular este equipo» antes de la primera marca.
CREATE OR REPLACE FUNCTION public.kiosco_estado_equipo(p_device_id uuid, p_device_token uuid)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE
  kd public.kiosk_devices%ROWTYPE;
BEGIN
  SELECT * INTO kd FROM public.kiosk_devices WHERE id = p_device_id;
  IF NOT FOUND OR NOT public.kiosco_token_ok(kd.device_token_hash, kd.device_token, p_device_token) THEN
    RETURN json_build_object('ok', false, 'motivo', 'INVALIDO');
  END IF;
  IF kd.status IS DISTINCT FROM 'ACTIVE' OR kd.revoked_at IS NOT NULL THEN
    RETURN json_build_object('ok', false, 'motivo', 'REVOCADO');
  END IF;
  IF public.sec_exige('kiosco_token_vence') THEN
    IF coalesce(kd.token_vence_at, 'infinity'::timestamptz) <= now() THEN
      RETURN json_build_object('ok', false, 'motivo', 'VENCIDO', 'vence_el', kd.token_vence_at);
    END IF;
    IF NOT public.kiosco_vigente(kd.token_vence_at, kd.vigencia_desde, kd.last_active_at) THEN
      RETURN json_build_object('ok', false, 'motivo', 'INACTIVO');
    END IF;
  END IF;
  UPDATE public.kiosk_devices SET last_active_at = now() WHERE id = kd.id;
  RETURN json_build_object(
    'ok', true, 'motivo', NULL,
    'branch_id', kd.branch_id, 'branch_name', (SELECT b.name FROM public.branches b WHERE b.id = kd.branch_id),
    'tipo', kd.tipo, 'device_name', kd.device_name, 'vence_el', kd.token_vence_at);
END $f$;
REVOKE EXECUTE ON FUNCTION public.kiosco_estado_equipo(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.kiosco_estado_equipo(uuid, uuid) TO anon, authenticated, service_role;
