-- Cuentas por cobrar enseña lo que el cliente ya pagó en su reserva y todavía no
-- entra a la factura (2026-12-26). Sólo los créditos que la persona puede ver:
-- la misma regla que creditos_clientes_select.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.creditos_pagado_por_entrar()
 RETURNS json
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_sala bigint;
BEGIN
  IF NOT public.auth_no_bloqueado() OR NOT public.auth_has_module_permission('cuentas_por_cobrar', 'can_view') THEN
    RETURN '[]'::json;
  END IF;
  IF public.auth_module_scope('cuentas_por_cobrar') IS DISTINCT FROM 'ALL' THEN
    v_sala := public.auth_employee_branch_id();
    IF v_sala IS NULL THEN RETURN '[]'::json; END IF;
  END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object('id', y.id, 'pagado', y.pagado)), '[]'::json)
            FROM public.creditos_pagado_sin_abonar(NULL, v_sala) y);
END;
$function$;
REVOKE ALL ON FUNCTION public.creditos_pagado_por_entrar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.creditos_pagado_por_entrar() TO authenticated, service_role;
