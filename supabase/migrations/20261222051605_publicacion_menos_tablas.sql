-- Memoria (3): 8 tablas salen de la publicación de tiempo real. Ninguna pantalla
-- del portal ni de la app las escucha desde 12f8bb293 (bbf9113a5 para
-- inventory_sync_log): cada cambio se decodificaba del WAL para nadie.
-- Se quedan bolsas, ruta_locations, notifications, announcements, banner_portal,
-- role_permissions, module_locks, app_chat_*, capturas_de_foto y
-- lector_remoto_lecturas. Volver atrás: ALTER PUBLICATION supabase_realtime ADD TABLE …
-- Ventana 06:00–11:59 UTC, después de la migración de tick-minuto-sql.
SET lock_timeout = '5s';

-- «Sólo si está»: DROP TABLE de una tabla que no está en la publicación lanza,
-- y en el entorno de pruebas la publicación puede no ser igual.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_sync_log', 'ventas_perdidas', 'pedidos', 'pedido_items',
                           'pedido_sucursal_status', 'pedido_item_eventos', 'rutas', 'ruta_pedidos']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_publication_tables
                WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
    ELSE
      RAISE NOTICE 'supabase_realtime no tiene %: se salta', t;
    END IF;
  END LOOP;
END $$;
