SET lock_timeout = '5s';

-- Se retira la capacidad `preventa_solo_mostrador` (decisión del usuario,
-- 2026-12-17): los dependientes usan el portal completo y la versión
-- simplificada del mostrador se descartó. La sembraron 20261212163837 (los
-- cargos que la tenían) y 20261212164853 (su fila de permisos restrictivos).
-- Producción no la lee en ningún lado.
DELETE FROM public.role_permissions WHERE module_key = 'preventa_solo_mostrador';
DELETE FROM public.permisos_restrictivos WHERE module_key = 'preventa_solo_mostrador';
