-- Al repartir los lotes por confirmar, uno que alguien contesta en ese instante
-- ya no cambia de sucursal (Revisión, 2026-12-25). Va después de
-- mig_confirmar_precios_lote.sql. Los permisos de la función se conservan.
SET lock_timeout = '5s';
CREATE OR REPLACE FUNCTION public.lote_precio_repartir() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE r record; v_carga jsonb; v_b bigint; v_n int := 0;
BEGIN
  -- Otra persona la está poniendo al día ahora mismo.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('lote_precio_repartir', 0)) THEN RETURN 0; END IF;
  CREATE TEMP TABLE IF NOT EXISTS _lpt (lote_id bigint PRIMARY KEY, tamano int, salas bigint[]) ON COMMIT DROP;
  TRUNCATE _lpt;
  INSERT INTO _lpt
  SELECT l.id, d.tamano, array_agg(DISTINCT m.branch_id ORDER BY m.branch_id)
    FROM lote_precio_dudas() d JOIN lotes l ON l.product_id = d.product_id AND l.lote <> 'INICIAL' AND l.origen <> 'interno'
    JOIN lote_existencias e ON e.lote_id = l.id AND NOT e.vencidos AND e.existencia > 0
    JOIN erp_sucursal_map m ON m.erp_sucursal_id = e.erp_sucursal_id
   -- Uno devuelto se pregunta otra vez aunque una sucursal ya lo haya contado: a ésa no le toca.
   WHERE NOT EXISTS (SELECT 1 FROM lote_precios p WHERE p.lote_id = l.id AND NOT p.vencidos AND p.confirmado AND p.unidades > 0
                        AND (p.erp_sucursal_id = e.erp_sucursal_id
                             OR NOT EXISTS (SELECT 1 FROM lote_precio_tareas t WHERE t.lote_id = l.id AND t.devuelto_at IS NOT NULL)))
   GROUP BY 1, 2;

  -- Se vendió todo, el producto dejó de tener dos precios o el lote ya se confirmó por otro lado.
  DELETE FROM lote_precio_tareas t WHERE t.estado = 'PENDIENTE' AND NOT EXISTS (SELECT 1 FROM _lpt n WHERE n.lote_id = t.lote_id);

  SELECT coalesce(jsonb_object_agg(branch_id, n), '{}') INTO v_carga FROM (SELECT branch_id, count(*) n FROM lote_precio_tareas GROUP BY 1) q;
  -- Primero los que sólo tiene una sucursal; los demás, a la que menos lleva.
  -- Si la que lo tenía asignado ya no lo tiene, pasa a otra.
  FOR r IN SELECT n.* FROM _lpt n WHERE NOT EXISTS (SELECT 1 FROM lote_precio_tareas t WHERE t.lote_id = n.lote_id AND (t.estado <> 'PENDIENTE' OR t.branch_id = ANY (n.salas))) ORDER BY cardinality(n.salas), n.lote_id LOOP
    SELECT s INTO v_b FROM unnest(r.salas) s ORDER BY coalesce((v_carga->>s::text)::int, 0), s LIMIT 1;
    INSERT INTO lote_precio_tareas (lote_id, branch_id, tamano) VALUES (r.lote_id, v_b, r.tamano)
      ON CONFLICT (lote_id) DO UPDATE SET branch_id = EXCLUDED.branch_id, tamano = EXCLUDED.tamano, updated_at = now()
      -- Alguien lo contestó mientras se repartía: se queda donde está.
      WHERE lote_precio_tareas.estado = 'PENDIENTE';
    v_carga := jsonb_set(v_carga, ARRAY[v_b::text], to_jsonb(coalesce((v_carga->>v_b::text)::int, 0) + 1));
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;
