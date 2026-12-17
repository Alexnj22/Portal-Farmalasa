SET lock_timeout = '5s';

-- Datos de clientes (revisión del 2026-12-17).
--
-- 1. Cinco funciones SECURITY DEFINER sin guarda propia quedaban abiertas a
--    toda sesión. Sólo las llaman edge functions con la llave del servidor u
--    otras funciones DEFINER (que corren como su dueño). `aplicar_espejo_erp`
--    escribía DUI, NIT, teléfono y dirección de cualquier cliente; las de
--    puntos cuadran o leen el saldo de cualquiera. `cola_espejo_portal_erp`
--    la sigue leyendo `push-cliente-erp`, que ahora comprueba el permiso de
--    Clientes antes y la lee con la llave del servidor.
REVOKE EXECUTE ON FUNCTION public.aplicar_espejo_erp(json)           FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.puntos_cuadrar(bigint, boolean)    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.puntos_estado_cuenta(bigint)       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cola_espejo_portal_erp(integer)    FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.completar_nit_proveedores(jsonb)   FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.aplicar_espejo_erp(json)           TO service_role;
GRANT  EXECUTE ON FUNCTION public.puntos_cuadrar(bigint, boolean)    TO service_role;
GRANT  EXECUTE ON FUNCTION public.puntos_estado_cuenta(bigint)       TO service_role;
GRANT  EXECUTE ON FUNCTION public.cola_espejo_portal_erp(integer)    TO service_role;
GRANT  EXECUTE ON FUNCTION public.completar_nit_proveedores(jsonb)   TO service_role;

-- 2. Las sesiones de la app de clientes: quien ve Clientes leía también el
--    `push_token` (con él se le manda una notificación a ese teléfono como si
--    fuera la farmacia) y el `token_hash` de la sesión. Ninguna pantalla los
--    lee; los usan las edge functions con la llave del servidor.
REVOKE SELECT ON public.app_cliente_sesiones FROM anon, authenticated;
GRANT SELECT (id, customer_id, preregistro_id, plataforma, dispositivo, acepta_avisos,
              created_at, ultimo_uso_at, revocada_at, alcance, avisos_formato, avisos_responde)
  ON public.app_cliente_sesiones TO authenticated;
