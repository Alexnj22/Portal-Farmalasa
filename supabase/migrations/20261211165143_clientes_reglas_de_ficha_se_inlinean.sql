-- Clientes: las cuatro reglas de la ficha se inlinean en quien las llama.
--
-- get_customers_stats tardaba 1.8–2 s (308 llamadas, media 854 ms, máx 4.7 s):
-- recorre las ~30k fichas y por cada una llama customer_ficha_estado,
-- es_cliente_mostrador, es_dui_valido y es_telefono_sv_valido. Las cuatro son
-- `LANGUAGE sql IMMUTABLE` pero llevaban `SET search_path`, y una función sql con
-- cláusula SET no se inlinea: 4 llamadas por fila = 120k llamadas de función.
-- Mismo criterio que venta_valida / venta_fiscal (CLAUDE.md): van sin SET a
-- propósito. No es un hueco: sólo usan funciones de pg_catalog, que va primero
-- en cualquier search_path, y no son SECURITY DEFINER.
--
-- es_dui_valido además armaba un generate_series por fila para el dígito
-- verificador; ahora es una suma escrita (mismos pesos 9..2). Comparado contra la
-- versión anterior sobre los 17,154 DUI distintos guardados más casos borde
-- (null, vacío, letras, 8 y 10 dígitos): 0 diferencias.
--
-- Medido como empleado (cuenta de QA) en transacción deshecha:
-- 1,773 ms → 333 ms, resultado idéntico
-- (total 29,665 · completas 17,064 · por_completar 8 · contribuyentes 96 · a_revisar 22).
SET lock_timeout = '5s';

ALTER FUNCTION public.customer_ficha_estado(text,text,text,text,text,text,text,text) RESET search_path;
ALTER FUNCTION public.es_cliente_mostrador(text,text) RESET search_path;
ALTER FUNCTION public.es_telefono_sv_valido(text) RESET search_path;

CREATE OR REPLACE FUNCTION public._dui_digito_ok(d text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $f$
  SELECT (10 - ((substr(d, 1, 1)::int * 9 + substr(d, 2, 1)::int * 8 + substr(d, 3, 1)::int * 7 + substr(d, 4, 1)::int * 6 + substr(d, 5, 1)::int * 5 + substr(d, 6, 1)::int * 4 + substr(d, 7, 1)::int * 3 + substr(d, 8, 1)::int * 2) % 10)) % 10 = substr(d, 9, 1)::int
$f$;
REVOKE EXECUTE ON FUNCTION public._dui_digito_ok(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dui_digito_ok(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.es_dui_valido(p_dui text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE
    WHEN length(regexp_replace(coalesce(p_dui, ''), '\D', '', 'g')) <> 9 THEN true
    ELSE public._dui_digito_ok(regexp_replace(p_dui, '\D', '', 'g'))
  END
$f$;
ALTER FUNCTION public.es_dui_valido(text) RESET search_path;
