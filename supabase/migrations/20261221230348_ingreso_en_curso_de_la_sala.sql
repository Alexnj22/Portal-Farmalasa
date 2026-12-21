SET lock_timeout = '5s';

-- El último producto que se movió en el ingreso al inventario de una sala, y hace
-- cuántos segundos SEGÚN LA BASE. La tarjeta de Pedidos decide con eso si «Se
-- está ingresando…». La edad se calcula acá porque el reloj del equipo miente:
-- con la hora atrasada, un ingreso ya terminado seguía contando como en curso y
-- escondía «Reintentar» (Revisión, 2026-12-21).
--
-- INVOKER: el RLS de pedido_traslado_linea decide qué sucursal ve cada quien.
CREATE OR REPLACE FUNCTION public.ingreso_en_curso_de_la_sala(p_pedido_id uuid, p_sucursal_id integer)
RETURNS json
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
  SELECT json_build_object(
           'estado', l.estado,
           'hace_s', extract(epoch FROM now() - l.updated_at))
    FROM public.pedido_traslado_linea l
   WHERE l.pedido_id = p_pedido_id
     AND l.erp_sucursal_id = p_sucursal_id
     AND l.estado IN ('recibiendo', 'recibida')
   ORDER BY l.updated_at DESC
   LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION public.ingreso_en_curso_de_la_sala(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ingreso_en_curso_de_la_sala(uuid, integer) TO authenticated, service_role;
