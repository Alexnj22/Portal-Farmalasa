SET lock_timeout = '5s';
-- Ola de la venta (13): el aviso de nota de crédito automática le llega sólo a
-- Jefe/a de Compras y Logística (cargo 12), no a todo el que edita Compras.
-- Se reescribe sobre la definición VIVA: sólo cambia el filtro de destinatarios.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.compra_nota_auto_cerrar(bigint,text,text,uuid)'::regprocedure);
  v_viejo text := $q$    FROM public.employees e
    JOIN public.role_permissions rp ON rp.role_id = e.role_id
   WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
     AND rp.module_key IN ('compras', 'cargar_compra') AND rp.can_edit;$q$;
  v_nuevo text := $q$    FROM public.employees e
   WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
     AND e.role_id = 12;  -- Jefe/a de Compras y Logística$q$;
BEGIN
  IF position(v_viejo in v_def) = 0 THEN
    RAISE EXCEPTION 'compra_nota_auto_cerrar no tiene el filtro esperado: no se toca';
  END IF;
  EXECUTE replace(v_def, v_viejo, v_nuevo);
END $$;
