SET lock_timeout = '5s';

-- El vencimiento del carné de dependiente se puede ver y guardar (2026-12-16).
-- La columna nació el 2026-12-10 sin salir en `employees_safe` ni permiso de
-- escritura: la ficha no la mostraba y lo escrito a mano se perdía. Se publica
-- con la misma regla que la dirección del carné. `carne_dependiente_leido_el`
-- sigue sin permiso a propósito: sólo lo escribe el barrido mensual.
-- La vista se amplía desde su definición viva: sólo se agrega una columna al final.
DO $mig$
DECLARE
  v_def text := pg_get_viewdef('public.employees_safe'::regclass);
  v_de text := 'AS cumple_mes_dia' || chr(10);
BEGIN
  IF v_def LIKE '%AS carne_dependiente_vence%' THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, v_de, ''))) <> length(v_de) THEN
    RAISE EXCEPTION 'employees_safe cambió: cumple_mes_dia ya no es la última columna';
  END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.employees_safe WITH (security_invoker = true) AS ' || replace(v_def, v_de,
    'AS cumple_mes_dia, CASE WHEN c.ver_personal OR e.id = c.mi_id THEN e.carne_dependiente_vence ELSE NULL::date END AS carne_dependiente_vence' || chr(10));
END $mig$;

-- La lectura la da `regrant_employees_columns` al cambiar la vista.
GRANT INSERT (carne_dependiente_vence), UPDATE (carne_dependiente_vence) ON public.employees TO authenticated;

NOTIFY pgrst, 'reload schema';
