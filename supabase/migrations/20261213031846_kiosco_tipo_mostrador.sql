SET lock_timeout = '5s';

-- El mostrador del vendedor como tercer tipo de equipo vinculado (2026-12-12,
-- usuario: «sí, pero sólo donde está aprobado»). Marca asistencia con el mismo
-- camino del marcador (token del equipo, kiosco_*), nunca con la sesión.
ALTER TABLE public.kiosk_devices DROP CONSTRAINT kiosk_devices_tipo_check;
ALTER TABLE public.kiosk_devices ADD CONSTRAINT kiosk_devices_tipo_check
  CHECK (tipo = ANY (ARRAY['marcacion'::text, 'caja'::text, 'mostrador'::text]));
ALTER TABLE public.kiosco_tickets_vinculacion DROP CONSTRAINT kiosco_tickets_vinculacion_tipo_check;
ALTER TABLE public.kiosco_tickets_vinculacion ADD CONSTRAINT kiosco_tickets_vinculacion_tipo_check
  CHECK (tipo = ANY (ARRAY['marcacion'::text, 'caja'::text, 'mostrador'::text]));

-- Tope por tipo: 1 caja, 3 marcadores, 6 mostradores por sucursal.
CREATE OR REPLACE FUNCTION public.kiosk_devices_tope()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_tope int := CASE NEW.tipo WHEN 'caja' THEN 1 WHEN 'mostrador' THEN 6 ELSE 3 END;
BEGIN
  IF NEW.status = 'ACTIVE'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'ACTIVE' OR OLD.tipo IS DISTINCT FROM NEW.tipo) THEN
    PERFORM pg_advisory_xact_lock(hashtext('kiosk_devices_tope'), NEW.branch_id::int);
    IF (SELECT count(*) FROM public.kiosk_devices
         WHERE branch_id = NEW.branch_id AND status = 'ACTIVE' AND tipo = NEW.tipo
           AND id IS DISTINCT FROM NEW.id) >= v_tope THEN
      RAISE EXCEPTION '%', CASE NEW.tipo
          WHEN 'caja' THEN 'Límite alcanzado: esta sucursal ya tiene su kiosco de caja.'
          WHEN 'mostrador' THEN 'Límite alcanzado: ya hay 6 mostradores activos en esta sucursal.'
          ELSE 'Límite alcanzado: ya hay 3 marcadores activos en esta sucursal.' END
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.kiosco_ticket_emitir(p_branch_id bigint, p_tipo text, p_nombre text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_alfabeto constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_bytes bytea := extensions.gen_random_bytes(10);
  v_codigo text := 'KV';
  v_nombre text;
  v_ticket public.kiosco_tickets_vinculacion;
BEGIN
  IF NOT (SELECT auth_has_module_permission('kiosco_vincular', 'can_view')) THEN
    RAISE EXCEPTION 'SIN_PERMISO';
  END IF;
  IF p_tipo NOT IN ('marcacion', 'caja', 'mostrador') THEN
    RAISE EXCEPTION 'TIPO_INVALIDO';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = p_branch_id) THEN
    RAISE EXCEPTION 'SUCURSAL_INVALIDA';
  END IF;
  -- Sólo para la sucursal propia, salvo alcance de red en el módulo: un
  -- equipo vinculado a otra sala marcaría y cobraría allí.
  IF NOT ((SELECT public.auth_module_scope('kiosco_vincular')) = 'ALL'
          OR p_branch_id = (SELECT public.auth_employee_branch_id())) THEN
    RAISE EXCEPTION 'SIN_ALCANCE';
  END IF;

  FOR i IN 0..9 LOOP
    v_codigo := v_codigo || substr(v_alfabeto, (get_byte(v_bytes, i) % 32) + 1, 1);
  END LOOP;
  v_nombre := coalesce(nullif(btrim(p_nombre), ''),
                       CASE p_tipo WHEN 'caja' THEN 'Kiosco de caja' WHEN 'mostrador' THEN 'Mostrador' ELSE 'Marcador' END);

  -- Retención: los tickets se vuelven inútiles a los 15 minutos; la traza se
  -- guarda 90 días, como el resto de los registros de sincronización.
  DELETE FROM public.kiosco_tickets_vinculacion WHERE created_at < now() - interval '90 days';

  INSERT INTO public.kiosco_tickets_vinculacion (codigo_hash, branch_id, tipo, device_name, emitido_por)
  VALUES (encode(extensions.digest(v_codigo, 'sha256'), 'hex'), p_branch_id, p_tipo, v_nombre, public.auth_employee_id())
  RETURNING * INTO v_ticket;

  RETURN json_build_object('codigo', v_codigo, 'vence_at', v_ticket.vence_at,
                           'tipo', v_ticket.tipo, 'device_name', v_ticket.device_name);
END;
$function$;
