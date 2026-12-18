SET lock_timeout = '5s';

-- El costo sólo con el permiso de Permisos (usuario, 2026-12-17: «si
-- cierralo»). Igual que `lotes` (20261217231216): `lote_kardex` y
-- `producto_presentaciones` tenían SELECT entero para authenticated con
-- policy `USING (true)`, así que cualquier empleado leía el costo de cada
-- movimiento del kardex y de cada presentación.
--
-- Una sola función para las tres tablas: la lista de columnas se DERIVA del
-- catálogo (todas menos las de costo) y el event trigger la reaplica en cada
-- ALTER TABLE, así una columna nueva nace con permiso y un `select('*')` no
-- da 403. Tabla nueva con costo = una línea más en `costo_fuera_de_la_api()`.
--
-- Revisado antes de aplicar: ninguna función INVOKER que authenticated pueda
-- ejecutar lee `lote_kardex`; la única que lee `producto_presentaciones`
-- (`precios_vigentes_json`) no pide el costo. Probadas como authenticated.
CREATE OR REPLACE FUNCTION public.costo_fuera_de_la_api()
RETURNS TABLE (tabla regclass, columnas text[])
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $fn$
  VALUES ('public.lotes'::regclass,                   ARRAY['costo_unidad', 'costo_confirmado']),
         ('public.lote_kardex'::regclass,             ARRAY['costo_unidad']),
         ('public.producto_presentaciones'::regclass, ARRAY['costo']);
$fn$;
REVOKE EXECUTE ON FUNCTION public.costo_fuera_de_la_api() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.costo_fuera_de_la_api() TO service_role;

CREATE OR REPLACE FUNCTION public.regrant_sin_costo(p_tabla regclass, p_fuera text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
    v_cols text;
BEGIN
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO v_cols
      FROM pg_attribute a
     WHERE a.attrelid = p_tabla AND a.attnum > 0 AND NOT a.attisdropped
       AND a.attname <> ALL (p_fuera);
    EXECUTE format('REVOKE SELECT ON %s FROM anon, authenticated', p_tabla);
    EXECUTE format('GRANT SELECT (%s) ON %s TO authenticated', v_cols, p_tabla);
END;
$fn$;
REVOKE EXECUTE ON FUNCTION public.regrant_sin_costo(regclass, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.regrant_sin_costo(regclass, text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.regrant_al_cambiar_tabla_con_costo()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
    r RECORD;
    c RECORD;
BEGIN
    FOR r IN SELECT DISTINCT objid FROM pg_event_trigger_ddl_commands() WHERE classid = 'pg_class'::regclass LOOP
        FOR c IN SELECT * FROM public.costo_fuera_de_la_api() f WHERE f.tabla = r.objid LOOP
            BEGIN
                PERFORM public.regrant_sin_costo(c.tabla, c.columnas);
            EXCEPTION WHEN OTHERS THEN
                -- Nunca aborta el DDL (misma razón que en employees_safe).
                RAISE WARNING 'No se pudieron reaplicar los permisos de %: %', c.tabla, SQLERRM;
            END;
        END LOOP;
    END LOOP;
END;
$fn$;

DROP EVENT TRIGGER IF EXISTS trg_regrant_lotes;
DROP FUNCTION IF EXISTS public.regrant_al_cambiar_lotes();
DROP FUNCTION IF EXISTS public.regrant_lotes_columns();
DROP EVENT TRIGGER IF EXISTS trg_regrant_sin_costo;
CREATE EVENT TRIGGER trg_regrant_sin_costo
    ON ddl_command_end
    WHEN TAG IN ('ALTER TABLE')
    EXECUTE FUNCTION public.regrant_al_cambiar_tabla_con_costo();

SELECT public.regrant_sin_costo(f.tabla, f.columnas) FROM public.costo_fuera_de_la_api() f;
