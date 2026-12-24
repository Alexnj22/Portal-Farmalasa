-- DATOS. Aprueban conteos los cuatro cargos de administración (usuario,
-- 2026-12-23: «aprueba conteo solo admin»): Talento Humano, Administrador,
-- Supervisor/a de Ventas y Gerente General. A este último le faltaba el permiso.
-- Va después del 6: desde ahí aprobar ya no manda nada a la caja sin autorizar.
SET lock_timeout = '5s';
DO $$
DECLARE n int;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.roles WHERE id = 2) THEN RAISE NOTICE 'sin cargos: base nueva'; RETURN; END IF;
  UPDATE public.role_permissions p SET can_approve = true, updated_at = now()
    FROM public.roles r
   WHERE r.id = p.role_id AND r.id = 2 AND r.name = 'Gerente General' AND p.module_key = 'conteo_inventario' AND p.can_view AND p.can_edit;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'El permiso de conteo de Gerente General no está como se esperaba'; END IF;
END $$;
