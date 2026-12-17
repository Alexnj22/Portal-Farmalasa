SET lock_timeout = '5s';

-- El costo de compra de un lote no sale por la API (revisión del 2026-12-17).
-- `lotes_select` es `USING (true)` para authenticated y la tabla tenía SELECT
-- entero: cualquier empleado leía `costo_unidad` y `costo_confirmado` de todo
-- el catálogo, con o sin permiso de ver costos.
--
-- Nadie del portal, la app ni las funciones lee esas dos columnas con la sesión
-- del usuario: las cuatro funciones que las leen son DEFINER y sólo las ejecuta
-- service_role. El único select del navegador (inventario inicial) pide lote,
-- vence y viñeta.
--
-- ── Por columna, y por qué se repara solo ─────────────────────────────────
-- Un REVOKE de columna no le gana a un GRANT de tabla, así que se quita el
-- SELECT de la tabla y se devuelve columna por columna, todas menos el costo.
-- La trampa es la de `employees_safe` (20260826222114): una columna NUEVA nace
-- sin permiso y un `select('*')` sobre `lotes` daría 403 entero. Por eso la
-- lista no se escribe a mano: la deriva `regrant_lotes_columns()` del catálogo,
-- y un event trigger la vuelve a correr en cada ALTER TABLE de `lotes`, dentro
-- de la misma transacción. Una columna de costo nueva se agrega a `v_fuera`.
CREATE OR REPLACE FUNCTION public.regrant_lotes_columns()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
    v_fuera text[] := ARRAY['costo_unidad', 'costo_confirmado'];
    v_cols  text;
BEGIN
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO v_cols
      FROM pg_attribute a
     WHERE a.attrelid = 'public.lotes'::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND a.attname <> ALL (v_fuera);
    EXECUTE 'REVOKE SELECT ON public.lotes FROM anon, authenticated';
    EXECUTE format('GRANT SELECT (%s) ON public.lotes TO authenticated', v_cols);
END;
$fn$;
REVOKE EXECUTE ON FUNCTION public.regrant_lotes_columns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.regrant_lotes_columns() TO service_role;

CREATE OR REPLACE FUNCTION public.regrant_al_cambiar_lotes()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
    r RECORD;
BEGIN
    FOR r IN SELECT * FROM pg_event_trigger_ddl_commands() LOOP
        IF r.object_identity = 'public.lotes' THEN
            BEGIN
                PERFORM public.regrant_lotes_columns();
            EXCEPTION WHEN OTHERS THEN
                -- Nunca aborta el DDL (misma razón que en employees_safe).
                RAISE WARNING 'No se pudieron reaplicar los permisos de lotes: %', SQLERRM;
            END;
            RETURN;
        END IF;
    END LOOP;
END;
$fn$;

DROP EVENT TRIGGER IF EXISTS trg_regrant_lotes;
CREATE EVENT TRIGGER trg_regrant_lotes
    ON ddl_command_end
    WHEN TAG IN ('ALTER TABLE')
    EXECUTE FUNCTION public.regrant_al_cambiar_lotes();

SELECT public.regrant_lotes_columns();
