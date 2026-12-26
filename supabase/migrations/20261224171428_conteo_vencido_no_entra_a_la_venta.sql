-- Lo que sobra de un lote ya vencido NO entra a la existencia para vender: queda
-- en «vencidos por apartar» (decisión del usuario, 23-dic-2026). No bloquea el
-- conteo. Lo que ya estaba registrado sigue como hoy: sale con el retiro.
-- Va después del 3 y del 9.
SET lock_timeout = '5s';

-- Por renglón: cuánto de lo contado está vencido (en su presentación) y cuántas
-- unidades sobran y no entran. Se decide por lote, para que una caja de más con
-- blísteres de menos del mismo lote no mueva nada. Vencido = ya lo estaba cuando
-- se contó, o quien contó lo marcó. El área de vencidos va aparte, como siempre.
CREATE FUNCTION public.conteo_vencido_contado(p_conteo_id uuid)
 RETURNS TABLE(item_id uuid, pid integer, lote text, vence date, factor integer, contado integer, no_entran integer)
 LANGUAGE plpgsql STABLE SET search_path TO 'public', 'extensions' SET plan_cache_mode TO 'force_custom_plan' SET enable_nestloop TO 'off'
AS $function$
BEGIN
  RETURN QUERY
  WITH marcado AS MATERIALIZED (
    SELECT x.item_id iid, bool_or(x.recuento) hay_rec,
           sum(x.cantidad) FILTER (WHERE NOT x.recuento AND x.vencido)::int n, sum(x.cantidad) FILTER (WHERE x.recuento AND x.vencido)::int nr
      FROM conteo_anotaciones x WHERE x.conteo_id = p_conteo_id AND x.anulada_at IS NULL GROUP BY 1
  ), i AS MATERIALIZED (
    SELECT t.id, t.erp_product_id pid, coalesce(nullif(btrim(t.lote), ''), '') lote, t.fecha_vencimiento vence, coalesce(t.diferencia, 0) dif, f.f,
           t.fecha_vencimiento < date_trunc('month', coalesce(t.recontado_at, t.contado_at, now()) AT TIME ZONE 'America/El_Salvador')::date AS por_fecha,
           t.fisico_cantidad fis, coalesce(CASE WHEN m.hay_rec THEN m.nr ELSE m.n END, 0) marcado
      FROM conteo_inventario_items t LEFT JOIN marcado m ON m.iid = t.id
      CROSS JOIN LATERAL (SELECT coalesce(substring(t.grupo_key FROM '^F(\d+)$')::int, substring(t.detalle FROM '^\s*1\s*[xX]\s*(\d+)\s*$')::int) f) f
     WHERE t.conteo_id = p_conteo_id AND NOT t.is_vencidos AND t.fisico_cantidad IS NOT NULL
  ), v AS (
    SELECT i.*, CASE WHEN i.por_fecha THEN i.fis ELSE least(i.marcado, i.fis) END AS venc FROM i
  ), l AS (
    SELECT v.*, sum(v.venc * coalesce(v.f, 1)) OVER w AS venc_lote, sum(v.dif * coalesce(v.f, 1)) OVER w AS neto,
           -- Sin contenido conocido y con diferencias en los dos sentidos no se puede netear: se ajusta a mano, como hoy.
           bool_or(v.f IS NULL) OVER w AND bool_or(v.dif < 0) OVER w AND bool_or(v.dif > 0) OVER w AS a_mano,
           sum(greatest(v.dif, 0) * coalesce(v.f, 1)) OVER (PARTITION BY v.pid, v.lote, v.vence ORDER BY v.venc = 0, v.id ROWS UNBOUNDED PRECEDING) AS suma
      FROM v WINDOW w AS (PARTITION BY v.pid, v.lote, v.vence)
  )
  SELECT l.id, l.pid, l.lote, l.vence, l.f, l.venc,
         CASE WHEN l.a_mano THEN 0 ELSE greatest(0, least(greatest(l.dif, 0) * coalesce(l.f, 1),
              least(greatest(l.neto, 0), l.venc_lote) - (l.suma - greatest(l.dif, 0) * coalesce(l.f, 1))))::int END
    FROM l WHERE l.venc_lote > 0;
END $function$;
REVOKE EXECUTE ON FUNCTION public.conteo_vencido_contado(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_vencido_contado(uuid) TO service_role;

-- La lista: los mismos datos de antes más `no_entran` (en la presentación del
-- renglón; null si no da entero), `no_entran_unidades` y `registrado_unidades`: lo que
-- queda por sacar del sistema con el retiro.
CREATE OR REPLACE FUNCTION public.conteo_vencidos_por_apartar(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_view');
BEGIN
  RETURN (SELECT coalesce(json_agg(json_build_object('item_id', i.id, 'producto_id', i.erp_product_id, 'producto', p.nombre, 'foto', p.foto_url, 'presentacion', i.presentacion,
            'lote', i.lote, 'vence', i.fecha_vencimiento, 'cantidad', a.contado,
            'no_entran', CASE WHEN a.no_entran % coalesce(a.factor, 1) = 0 THEN a.no_entran / coalesce(a.factor, 1) END,
            'no_entran_unidades', a.no_entran, 'registrado_unidades', greatest(a.contado * coalesce(a.factor, 1) - a.no_entran, 0)) ORDER BY p.nombre, i.lote), '[]'::json)
    FROM conteo_vencido_contado(v_c.id) a
    JOIN conteo_inventario_items i ON i.id = a.item_id JOIN products p ON p.id = i.erp_product_id WHERE a.contado > 0);
END $$;

-- El plan de la caja y su valor, sin lo que no entra.
DO $p$
DECLARE r record; d text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.conteo_caja_plan(uuid)', 1, $a$  x AS (
$a$, $n$  -- Lo vencido que sobra no entra a la venta: queda por apartar.
  nv AS (
    SELECT q.pid, q.lote, q.vence, sum(q.no_entran)::int AS u FROM public.conteo_vencido_contado(p_conteo_id) q
    WHERE q.no_entran > 0 GROUP BY 1, 2, 3
  ),
  x AS (
$n$),
    ('public.conteo_caja_plan(uuid)', 2, $a$    FROM x WHERE x.unidades <> 0 OR x.sin_factor
$a$, $n$    FROM (SELECT x1.pid, x1.venc, x1.lote, x1.vence, x1.unidades - coalesce(nv.u, 0) AS unidades, x1.sin_factor,
                 CASE WHEN nv.u IS NULL THEN x1.en_pres ELSE '[]'::jsonb END AS en_pres, nv.u
            FROM x x1 LEFT JOIN nv ON NOT x1.venc AND nv.pid = x1.pid AND nv.lote = x1.lote AND coalesce(nv.vence, 'infinity') = coalesce(x1.vence, 'infinity')) x
    WHERE x.unidades <> 0 OR (x.sin_factor AND x.u IS NULL)
$n$),
    ('public.conteo_caja_valores(uuid)', 3, $a$FROM public.conteo_inventario_items i LEFT JOIN$a$,
      $n$FROM (SELECT t.*, coalesce(nv.no_entran, 0) nv FROM public.conteo_inventario_items t LEFT JOIN public.conteo_vencido_contado(p_conteo_id) nv ON nv.item_id = t.id WHERE t.conteo_id = p_conteo_id) i LEFT JOIN$n$),
    ('public.conteo_caja_valores(uuid)', 4, $a$sum(i.diferencia * coalesce(substring(i.grupo_key FROM '^F(\d+)$')::int,
                                             substring(i.detalle FROM '^\s*1\s*[xX]\s*(\d+)\s*$')::int, 1))::int u$a$,
      $n$sum(i.diferencia * fa.f - i.nv)::int u$n$),
    ('public.conteo_caja_valores(uuid)', 5, $a$round(sum(i.diferencia * k.costo_unitario)::numeric, 2)$a$, $n$round(sum((i.diferencia - i.nv::numeric / fa.f) * k.costo_unitario)::numeric, 2)$n$),
    ('public.conteo_caja_valores(uuid)', 6, $a$ON k.item_id = i.id
$a$, $n$ON k.item_id = i.id
            CROSS JOIN LATERAL (SELECT coalesce(substring(i.grupo_key FROM '^F(\d+)$')::int, substring(i.detalle FROM '^\s*1\s*[xX]\s*(\d+)\s*$')::int, 1) f) fa
$n$)
  ) v(f, n, antes, despues) ORDER BY n
  LOOP
    d := pg_get_functiondef(r.f::regprocedure);
    IF (length(d) - length(replace(d, r.antes, ''))) <> length(r.antes) THEN RAISE EXCEPTION '% no tiene la forma esperada (paso %)', r.f, r.n; END IF;
    EXECUTE replace(d, r.antes, r.despues);
  END LOOP;
END $p$;
