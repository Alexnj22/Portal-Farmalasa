-- Los POS con que se cobra con tarjeta, aparte de los del corresponsal.
-- `caja_terminales_pos` sólo tenía los seis del corresponsal, y la pantalla de
-- cobro los ofrecía para la tarjeta. Una sucursal puede tener varios de cada uno.
-- Los NÚMEROS de cada sucursal van en otra migración, cuando se confirmen.
SET lock_timeout = '5s';

ALTER TABLE public.caja_terminales_pos
  ADD COLUMN uso text NOT NULL DEFAULT 'corresponsal'
  CONSTRAINT caja_terminales_pos_uso_check CHECK (uso IN ('corresponsal', 'tarjeta'));
COMMENT ON COLUMN public.caja_terminales_pos.uso IS
  'corresponsal = los depósitos y retiros del banco; tarjeta = las ventas y abonos con tarjeta.';

-- El corresponsal sigue mirando SÓLO lo suyo: se comporta igual que antes.
CREATE OR REPLACE FUNCTION public.caja_sala_de_terminal(p_lectura jsonb)
 RETURNS bigint LANGUAGE sql STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE WHEN count(DISTINCT t.branch_id) = 1 THEN min(t.branch_id) END
    FROM jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(p_lectura -> 'leido' -> 'numeros_del_papel') = 'array'
                THEN p_lectura -> 'leido' -> 'numeros_del_papel' ELSE '[]'::jsonb END) n
    JOIN public.caja_terminales_pos t
      ON public.caja_huella_de_terminal(t.terminal) = public.caja_huella_de_terminal(n)
     AND t.uso = 'corresponsal'
   WHERE n ~ '^\d{8}$';
$function$;

-- El POS de tarjeta que dice un voucher ya leído. Con la misma huella (8/0 y
-- 1/4 se confunden en el papel). Sin uno solo que coincida, NULL: no se adivina.
CREATE OR REPLACE FUNCTION public.caja_pos_de_tarjeta_del_voucher(p_lectura jsonb)
 RETURNS json LANGUAGE sql STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE WHEN count(DISTINCT t.id) = 1
              THEN json_build_object('terminal', min(t.terminal), 'entidad', min(t.entidad), 'branch_id', min(t.branch_id)) END
    FROM jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(p_lectura -> 'leido' -> 'numeros_del_papel') = 'array'
                THEN p_lectura -> 'leido' -> 'numeros_del_papel' ELSE '[]'::jsonb END) n
    JOIN public.caja_terminales_pos t
      ON public.caja_huella_de_terminal(t.terminal) = public.caja_huella_de_terminal(n)
     AND t.uso = 'tarjeta'
   WHERE n ~ '^\d{8}$';
$function$;
REVOKE EXECUTE ON FUNCTION public.caja_pos_de_tarjeta_del_voucher(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_pos_de_tarjeta_del_voucher(jsonb) TO authenticated, service_role;

-- Mantenimiento: cuenta los POS de TARJETA y dice si hay computadora de caja.
CREATE OR REPLACE FUNCTION public.get_cobro_kiosco_estado()
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('maintenance', 'can_view')) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(json_build_object(
             'branch_id', c.branch_id, 'sucursal', b.name, 'encendido', c.encendido, 'nota', c.nota,
             'cambiado_at', c.cambiado_at, 'cambiado_por', c.cambiado_por,
             'terminales', (SELECT count(*) FROM public.caja_terminales_pos t WHERE t.branch_id = c.branch_id AND t.uso = 'tarjeta'),
             'equipos_de_caja', (SELECT count(*) FROM public.kiosk_devices d WHERE d.branch_id = c.branch_id AND d.tipo = 'caja' AND d.status = 'ACTIVE'),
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
