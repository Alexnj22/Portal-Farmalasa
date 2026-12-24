-- Cuánto vale lo que entra y lo que sale de la caja, en cada línea.
-- Con el costo que guardó el conteo. Sólo para quien puede ver montos
-- (`conteo_inventario_ver_montos`): a los demás no les llega ningún campo nuevo.
-- El plan que usa la caja (`conteo_caja_plan`) no se toca. Va antes o después del 6.
SET lock_timeout = '5s';

-- Una fila por producto: «lote|vence» → unidades y valor del plan. `valor` null
-- si a algo de esa línea le falta el costo.
CREATE FUNCTION public.conteo_caja_valores(p_conteo_id uuid)
 RETURNS TABLE(producto_id integer, vencidos boolean, valores jsonb)
 LANGUAGE plpgsql STABLE SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT coalesce(public.auth_has_module_permission('conteo_inventario_ver_montos', 'can_view'), false) THEN RETURN; END IF;
  RETURN QUERY
  SELECT q.pid, q.venc, jsonb_object_agg(q.clave, jsonb_build_object('u', q.u, 'v', q.v))
    FROM (SELECT i.erp_product_id pid, i.is_vencidos venc,
                 coalesce(nullif(btrim(i.lote), ''), '') || '|' || coalesce(i.fecha_vencimiento::text, '') clave,
                 sum(i.diferencia * coalesce(substring(i.grupo_key FROM '^F(\d+)$')::int,
                                             substring(i.detalle FROM '^\s*1\s*[xX]\s*(\d+)\s*$')::int, 1))::int u,
                 CASE WHEN bool_and(k.costo_unitario IS NOT NULL) THEN round(sum(i.diferencia * k.costo_unitario)::numeric, 2) END v
            FROM public.conteo_inventario_items i LEFT JOIN public.conteo_inventario_costos k ON k.item_id = i.id
           WHERE i.conteo_id = p_conteo_id AND i.fisico_cantidad IS NOT NULL AND coalesce(i.diferencia, 0) <> 0
             AND NOT EXISTS (SELECT 1 FROM public.conteo_inventario_item_history h WHERE h.item_id = i.id AND h.evento = 'CIERRE')
           GROUP BY 1, 2, 3) q
   GROUP BY 1, 2;
END $function$;

-- Las mismas líneas con «valor». Si la línea ya no mueve lo del plan (se corrigió
-- al aplicar), queda null: no se inventa. Lo contrario, al revertir, cambia de signo.
CREATE FUNCTION public.conteo_lineas_con_valor(p_lineas jsonb, p_valores jsonb)
 RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE WHEN p_valores IS NULL OR jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' THEN p_lineas ELSE
    (SELECT coalesce(jsonb_agg(x.l || jsonb_build_object('valor',
              CASE WHEN (x.l->>'unidades')::numeric = (x.p->>'u')::numeric THEN (x.p->>'v')::numeric
                   WHEN (x.l->>'unidades')::numeric = -(x.p->>'u')::numeric THEN -(x.p->>'v')::numeric END) ORDER BY x.n), '[]'::jsonb)
       FROM (SELECT e.l, e.n, p_valores->(coalesce(e.l->>'lote', '') || '|' || coalesce(e.l->>'vence', '')) p
               FROM jsonb_array_elements(p_lineas) WITH ORDINALITY e(l, n)) x) END
$function$;
REVOKE EXECUTE ON FUNCTION public.conteo_caja_valores(uuid), public.conteo_lineas_con_valor(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_caja_valores(uuid), public.conteo_lineas_con_valor(jsonb, jsonb) TO service_role;

-- Las dos lecturas, a partir de lo que haya en la base.
DO $p$
DECLARE r record; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.get_conteo_caja_plan(uuid)', 1, $a$'lineas', pl.lineas)$a$, $n$'lineas', public.conteo_lineas_con_valor(pl.lineas, coalesce(vl.valores, (SELECT CASE WHEN public.auth_has_module_permission('conteo_inventario_ver_montos', 'can_view') THEN '{}'::jsonb END))))$n$),
    ('public.get_conteo_caja_plan(uuid)', 2, $a$LEFT JOIN public.products p ON p.id = pl.erp_product_id), '[]'::json) END);$a$,
      $n$LEFT JOIN public.products p ON p.id = pl.erp_product_id
      LEFT JOIN public.conteo_caja_valores(p_conteo_id) vl ON vl.producto_id = pl.erp_product_id AND vl.vencidos = pl.is_vencidos), '[]'::json) END);$n$),
    ('public.get_conteo_caja(uuid)', 3, $a$'lineas', m.lineas,$a$, $n$'lineas', public.conteo_lineas_con_valor(m.lineas, coalesce(vl.valores, (SELECT CASE WHEN public.auth_has_module_permission('conteo_inventario_ver_montos', 'can_view') THEN '{}'::jsonb END))),$n$),
    ('public.get_conteo_caja(uuid)', 4, $a$LEFT JOIN public.products p ON p.id = m.erp_product_id$a$, $n$LEFT JOIN public.products p ON p.id = m.erp_product_id
      LEFT JOIN public.conteo_caja_valores(p_conteo_id) vl ON vl.producto_id = m.erp_product_id AND vl.vencidos = m.is_vencidos$n$)
  ) v(f, n, antes, despues) ORDER BY n
  LOOP
    d := pg_get_functiondef(r.f::regprocedure);
    IF (length(d) - length(replace(d, r.antes, ''))) <> length(r.antes) THEN RAISE EXCEPTION '% no tiene la forma esperada (paso %)', r.f, r.n; END IF;
    EXECUTE replace(d, r.antes, r.despues);
  END LOOP;
END $p$;

-- jsonb-agg: las líneas de un solo producto (un puñado); no arma el conteo entero.
