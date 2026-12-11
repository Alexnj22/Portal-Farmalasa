SET lock_timeout = '5s';

-- Cobro desde el portal: listo para las seis sucursales de venta, encendido
-- por sucursal con un interruptor (lista de la 3.0, punto 4, 2026-12-11).
-- Todas nacen APAGADAS: el piloto (Salud 3 y Salud 4) sigue esperando la fecha
-- del usuario, y ninguna se enciende sola.

ALTER TABLE public.cobro_kiosco_sucursales
  ADD COLUMN IF NOT EXISTS cambiado_at timestamptz,
  ADD COLUMN IF NOT EXISTS cambiado_por uuid REFERENCES public.employees(id);

INSERT INTO public.cobro_kiosco_sucursales (branch_id, encendido, nota)
SELECT m.branch_id, false, 'Lista para encender (3.0). Se enciende desde Mantenimiento.'
  FROM public.erp_sucursal_map m
 WHERE NOT m.es_bodega
ON CONFLICT (branch_id) DO NOTHING;

-- El interruptor. Lo mueve quien administra Mantenimiento, con motivo, y queda
-- en la bitácora.
CREATE OR REPLACE FUNCTION public.set_cobro_kiosco_encendido(p_branch_id bigint, p_encendido boolean, p_motivo text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_quien uuid := (SELECT public.auth_employee_id());
  v_antes boolean;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('maintenance', 'can_edit')) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  SELECT encendido INTO v_antes FROM public.cobro_kiosco_sucursales WHERE branch_id = p_branch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa sucursal no cobra desde el portal.'; END IF;
  UPDATE public.cobro_kiosco_sucursales
     SET encendido = p_encendido,
         nota = coalesce(nullif(btrim(coalesce(p_motivo, '')), ''), nota),
         cambiado_at = now(), cambiado_por = v_quien
   WHERE branch_id = p_branch_id;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_quien, CASE WHEN p_encendido THEN 'COBRO_PORTAL_ENCENDIDO' ELSE 'COBRO_PORTAL_APAGADO' END, p_branch_id::text,
          jsonb_build_object('antes', v_antes, 'ahora', p_encendido, 'motivo', nullif(btrim(coalesce(p_motivo, '')), '')), 'ADMIN_PANEL');
  RETURN jsonb_build_object('branch_id', p_branch_id, 'encendido', p_encendido);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.set_cobro_kiosco_encendido(bigint, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_cobro_kiosco_encendido(bigint, boolean, text) TO authenticated, service_role;

-- Qué tiene cada sucursal para cobrar: el interruptor y lo que el cobro necesita
-- (la caja de impresión viva y una terminal POS para tarjeta).
CREATE OR REPLACE FUNCTION public.get_cobro_kiosco_estado()
RETURNS json
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('maintenance', 'can_view')) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
             'branch_id', c.branch_id, 'sucursal', b.name, 'encendido', c.encendido, 'nota', c.nota,
             'cambiado_at', c.cambiado_at, 'cambiado_por', c.cambiado_por,
             'terminales', (SELECT count(*) FROM public.caja_terminales_pos t WHERE t.branch_id = c.branch_id),
             'caja_latido', (SELECT max(d.ultimo_latido) FROM public.impresion_dispositivos d WHERE d.branch_id = c.branch_id AND d.activo),
             'cobros', (SELECT count(*) FROM public.cobro_kiosco_cobros k JOIN public.preventas p ON p.id = k.preventa_id
                         WHERE p.branch_id = c.branch_id AND k.estado = 'finalizada'),
             'ultimo_cobro', (SELECT max(k.created_at) FROM public.cobro_kiosco_cobros k JOIN public.preventas p ON p.id = k.preventa_id
                         WHERE p.branch_id = c.branch_id AND k.estado = 'finalizada'))
           ORDER BY b.name), '[]'::json)
      FROM public.cobro_kiosco_sucursales c JOIN public.branches b ON b.id = c.branch_id
  );
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.get_cobro_kiosco_estado() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_cobro_kiosco_estado() TO authenticated, service_role;
