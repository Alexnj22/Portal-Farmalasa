SET lock_timeout = '5s';
-- Ola de la venta (18), decisión del usuario vía Integración (2026-12-12): el
-- mostrador del dependiente. La capacidad `preventa_solo_mostrador` (dentro de
-- Preventa) hace que el cargo venda desde /mostrador —entra con carné o
-- usuario y llega directo a su sucursal—; la Preventa completa queda para
-- administración y supervisión. Sin fila, nada cambia; la pantalla que la lee
-- llega con la 3.0 (y con ella su entrada en permissionModules.js).
-- Cargos: 30 Dependiente de Farmacia, 8 Regente, 19 Jefe/a de Sala, 20
-- Subjefe/a de Sala. No va a 23 (Regente de Enfermería).
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve)
SELECT r.id, 'preventa_solo_mostrador', true, false, false
  FROM public.roles r
 WHERE r.id IN (30, 8, 19, 20)
   AND NOT EXISTS (SELECT 1 FROM public.role_permissions y WHERE y.role_id = r.id AND y.module_key = 'preventa_solo_mostrador');
