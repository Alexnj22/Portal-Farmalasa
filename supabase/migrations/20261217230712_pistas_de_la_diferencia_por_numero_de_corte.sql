SET lock_timeout = '5s';

-- Las pistas por el número del corte en la caja (2026-12-17, pedido de Diseño):
-- al hacer el corte, la pantalla sólo conoce ese número; la fila de
-- `cortes_caja` llega después, con la lectura de la caja. Mientras no exista,
-- devuelve NULL —«todavía no se puede saber»—, que no es lo mismo que [] —«no
-- hay pistas»—. Sin la fila no hay diferencia ni hora que comparar.
CREATE OR REPLACE FUNCTION public.pistas_de_la_diferencia(p_branch bigint, p_erp_corte integer)
RETURNS json
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
  SELECT public.pistas_de_la_diferencia(c.id)
    FROM public.cortes_caja c
   WHERE c.branch_id = p_branch AND c.erp_corte_id = p_erp_corte;
$$;
REVOKE EXECUTE ON FUNCTION public.pistas_de_la_diferencia(bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pistas_de_la_diferencia(bigint, integer) TO authenticated, service_role;
