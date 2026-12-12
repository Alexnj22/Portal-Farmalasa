SET lock_timeout = '5s';
-- Ola de la venta (1), hallazgo de Integración en el entorno de pruebas
-- (2026-12-12): MAGNESIA PHILLIP X 120ML trae dos viñetas IGUALES (mismo tipo,
-- misma viñeta, mismo precio) y la línea quedaba con `precio_elegido: false`.
-- No había nada que elegir: la pantalla las junta en una y la venta se
-- trababa. Ahora «única» cuenta opciones DISTINTAS por (viñeta, precio, tipo),
-- no filas. El freno `preventa_vineta_elegida` de preventa_directa_preparar lee
-- este mismo `precio_elegido`, así que se corrige con esto.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.preventa_cotizar(bigint,bigint,jsonb)'::regprocedure);
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ($q$        SELECT count(*) AS n,
$q$, $q$        SELECT count(*) AS n, count(DISTINCT (z.vineta, z.precio, upper(z.tipo))) AS nd,
$q$, 1),
    ($q$coalesce(vin.n, 0) <= 1$q$, $q$coalesce(vin.nd, 0) <= 1$q$, 2)
  ) v(viejo, nuevo, veces) LOOP
    IF (length(v_def) - length(replace(v_def, f.viejo, ''))) / length(f.viejo) <> f.veces THEN
      RAISE EXCEPTION 'preventa_cotizar no tiene el trozo esperado, no se toca: %', left(f.viejo, 80);
    END IF;
    v_def := replace(v_def, f.viejo, f.nuevo);
  END LOOP;
  EXECUTE v_def;
END $$;
