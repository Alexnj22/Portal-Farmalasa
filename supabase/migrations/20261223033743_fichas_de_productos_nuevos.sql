-- Los datos que la copia del catálogo no trae (exento, marca, proveedor y cada
-- presentación con su número) sólo se leían a mano: al 22-dic había 20 productos
-- activos sin ellos. Una pasada a las 2:45 a. m. lee los que faltan, hasta 25,
-- con la función que ya existe. Primero los más nuevos: uno que falle siempre no
-- deja afuera a los demás. Si no falta ninguno, no llama.
SET lock_timeout = '5s';

DO $mig$
BEGIN
  -- El entorno de pruebas no tiene el secreto: allá no se programa.
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'admin_invoke_secret') THEN
    RAISE NOTICE 'Sin admin_invoke_secret: no se programa la lectura de productos nuevos.';
    RETURN;
  END IF;
  PERFORM cron.schedule('leer-fichas-nuevas-0245-sv', '45 8 * * *', $cron$
  SELECT net.http_post(
    url     := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/leer-fichas-productos',
    headers := jsonb_build_object('Content-Type','application/json',
                 'Authorization','Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='admin_invoke_secret')),
    body    := jsonb_build_object('product_ids', x.ids),
    timeout_milliseconds := 140000)
  FROM (SELECT jsonb_agg(n.id) AS ids
          FROM (SELECT p.id FROM public.products p
                 WHERE p.activo AND NOT EXISTS (SELECT 1 FROM public.producto_ficha f WHERE f.product_id = p.id)
                 ORDER BY p.id DESC LIMIT 25) n) x
  WHERE x.ids IS NOT NULL AND public.erp_conectado('catalogo')
  $cron$);
END $mig$;
