SET lock_timeout = '5s';

-- Conteo por zonas, parte 4 (2026-12-22): conteos cortos, estantes, reporte y
-- aviso de lo que lleva un día sin aprobar.

-- Qué conviene contar hoy: lo que vale más, lo que más se vende, lo que ya
-- falló antes y lo que lleva más tiempo sin contarse. Lo que está en un conteo
-- abierto no se repite.
CREATE FUNCTION public.conteo_corto_sugerir(p_branch_id bigint, p_cuantos integer DEFAULT 25) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $$
DECLARE v_ids int[];
BEGIN
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_edit'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND p_branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  SELECT array_agg(m.erp_sucursal_id) INTO v_ids FROM erp_sucursal_map m WHERE m.branch_id = p_branch_id;
  RETURN (
    WITH e AS MATERIALIZED (
      SELECT i.erp_product_id pid, sum(i.cantidad * coalesce(substring(i.detalle FROM '^\s*1\s*[xX]\s*(\d+)\s*$')::int, 1)) u
        FROM inventory i WHERE i.erp_sucursal_id = ANY (v_ids) AND NOT i.is_vencidos GROUP BY 1 HAVING sum(i.cantidad) > 0
    ), c AS MATERIALIZED (
      SELECT DISTINCT ON (pp.product_id) pp.product_id pid, pp.costo / pp.factor costo FROM product_precios pp
       WHERE pp.activo AND pp.factor > 0 AND pp.costo > 0 ORDER BY pp.product_id, pp.factor, pp.id
    ), v AS MATERIALIZED (
      SELECT s.erp_product_id pid, max(coalesce(s.velocity_30d, s.daily_velocity, 0)) vel FROM product_stock_params s WHERE s.erp_sucursal_id = ANY (v_ids) GROUP BY 1
    ), h AS MATERIALIZED (
      SELECT i.erp_product_id pid, max(coalesce(i.recontado_at, i.contado_at)) ultimo,
             count(DISTINCT q.id) FILTER (WHERE i.diferencia <> 0 AND coalesce(i.motivo, '') <> 'LOTE_EQUIVOCADO' AND q.created_at > now() - interval '12 months') fallos,
             bool_or(q.status <> 'CERRADO') abierto
        FROM conteo_inventario_items i JOIN conteos_inventario q ON q.id = i.conteo_id WHERE q.branch_id = p_branch_id GROUP BY 1
    ), t AS (
      SELECT p.id, p.nombre, p.foto_url, round((e.u * coalesce(c.costo, 0))::numeric, 2) valor, round(coalesce(v.vel, 0)::numeric, 2) vel, coalesce(h.fallos, 0) fallos, h.ultimo,
             35 * percent_rank() OVER (ORDER BY e.u * coalesce(c.costo, 0)) + 25 * percent_rank() OVER (ORDER BY coalesce(v.vel, 0))
             + 10 * least(coalesce(h.fallos, 0), 3) + 10 * least(extract(epoch FROM now() - coalesce(h.ultimo, now() - interval '1 year')) / 86400 / 180, 1) puntos
        FROM e JOIN products p ON p.id = e.pid AND p.activo LEFT JOIN c ON c.pid = e.pid LEFT JOIN v ON v.pid = e.pid LEFT JOIN h ON h.pid = e.pid
       WHERE NOT coalesce(h.abierto, false) AND (h.ultimo IS NULL OR h.ultimo < now() - interval '7 days' OR h.fallos > 0)
       ORDER BY puntos DESC, p.id LIMIT least(greatest(coalesce(p_cuantos, 25), 1), 200))
    SELECT coalesce(json_agg(json_build_object('id', t.id, 'nombre', t.nombre, 'foto', t.foto_url, 'fallos', t.fallos, 'ultimo_conteo', t.ultimo,
             'valor', CASE WHEN auth_has_module_permission('conteo_inventario_ver_montos', 'can_view') THEN t.valor END,
             'porque', CASE WHEN t.fallos > 0 THEN 'Ya tuvo diferencias' WHEN t.ultimo IS NULL THEN 'Nunca se ha contado' WHEN t.vel >= 1 THEN 'Se vende mucho' ELSE 'Vale mucho' END) ORDER BY t.puntos DESC, t.id), '[]'::json) FROM t);
END $$;

-- Estantes de la sucursal. El código que se imprime y se lee es EST- y su número.
CREATE FUNCTION public.ubicaciones_ver(p_branch_id bigint) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_view'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND p_branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object('id', u.id, 'codigo', 'EST-' || u.id, 'zona', u.zona, 'nombre', u.nombre, 'orden', u.orden, 'activa', u.activa,
            'productos', (SELECT count(*) FROM producto_ubicaciones p WHERE p.ubicacion_id = u.id)) ORDER BY u.zona, u.orden, u.id), '[]'::json)
            FROM sucursal_ubicaciones u WHERE u.branch_id = p_branch_id);
END $$;

-- Agrega o cambia; un estante no se borra (lo contado lo nombra): se desactiva.
CREATE FUNCTION public.ubicaciones_guardar(p_branch_id bigint, p_estantes jsonb) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', 'can_edit'), false) OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND p_branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  IF jsonb_typeof(p_estantes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_estantes) > 300
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_estantes) x WHERE length(btrim(coalesce(x->>'zona', ''))) NOT BETWEEN 1 AND 60 OR length(btrim(coalesce(x->>'nombre', ''))) NOT BETWEEN 1 AND 60) THEN RAISE EXCEPTION 'UBICACION_INVALIDA'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_estantes) x WHERE x->>'id' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sucursal_ubicaciones u WHERE u.id = (x->>'id')::bigint AND u.branch_id = p_branch_id)) THEN RAISE EXCEPTION 'UBICACION_DE_OTRA_SUCURSAL'; END IF;
  BEGIN
    UPDATE sucursal_ubicaciones u SET zona = btrim(x.v->>'zona'), nombre = btrim(x.v->>'nombre'), orden = coalesce((x.v->>'orden')::int, x.n::int), activa = coalesce((x.v->>'activa')::boolean, true)
      FROM jsonb_array_elements(p_estantes) WITH ORDINALITY x(v, n) WHERE u.id = (x.v->>'id')::bigint AND u.branch_id = p_branch_id;
    INSERT INTO sucursal_ubicaciones (branch_id, zona, nombre, orden, activa, created_by)
    SELECT p_branch_id, btrim(x.v->>'zona'), btrim(x.v->>'nombre'), coalesce((x.v->>'orden')::int, x.n::int), coalesce((x.v->>'activa')::boolean, true), auth_employee_id()
      FROM jsonb_array_elements(p_estantes) WITH ORDINALITY x(v, n) WHERE x.v->>'id' IS NULL;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'UBICACION_REPETIDA';
  END;
  RETURN ubicaciones_ver(p_branch_id);
END $$;

-- El reporte completo del conteo. La salida la anota la pantalla (registrar_egreso).
CREATE FUNCTION public.conteo_reporte(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' SET enable_nestloop = off AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_view'); v_monto boolean := coalesce(auth_has_module_permission('conteo_inventario_ver_montos', 'can_view'), false);
BEGIN
  IF v_c.status NOT IN ('FINALIZADO','CERRADO') THEN RAISE EXCEPTION 'CONTEO_SIN_FINALIZAR'; END IF;
  IF NOT coalesce(auth_has_module_permission('conteo_inventario_descargar', 'can_view'), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  RETURN json_build_object(
    'conteo', (SELECT json_build_object('id', v_c.id, 'sucursal', b.name, 'estado', v_c.status, 'abierto_el', v_c.created_at, 'finalizado_el', v_c.finalizado_at, 'aprobado_el', v_c.aprobado_at,
                 'abrio', (SELECT nombre_corto FROM employees WHERE id = v_c.created_by), 'finalizo', (SELECT nombre_corto FROM employees WHERE id = v_c.finalizado_por),
                 'aprobo', (SELECT nombre_corto FROM employees WHERE id = v_c.aprobado_por), 'nota', v_c.nota_aprobacion,
                 'faltante', CASE WHEN v_monto THEN v_c.valor_faltante END, 'sobrante', CASE WHEN v_monto THEN v_c.valor_sobrante END) FROM branches b WHERE b.id = v_c.branch_id),
    'zonas', (SELECT coalesce(json_agg(json_build_object('nombre', z.nombre, 'terminada_el', z.terminada_at,
                 'personas', (SELECT string_agg(e.nombre_corto, ', ' ORDER BY q.created_at) FROM conteo_zona_personas q JOIN employees e ON e.id = q.employee_id WHERE q.zona_id = z.id)) ORDER BY z.orden, z.id), '[]'::json)
                FROM conteo_zonas z WHERE z.conteo_id = p_conteo_id),
    'productos', (
      WITH a AS MATERIALIZED (
        SELECT x.item_id, string_agg(DISTINCT z.nombre, ', ') zonas, string_agg(DISTINCT u.zona || ' ' || u.nombre, ', ') estantes,
               string_agg(DISTINCT '$' || to_char(x.precio_impreso, 'FM999990.00') || CASE WHEN x.precio_unidades > 1 THEN ' x' || x.precio_unidades ELSE '' END, ', ') precios
          FROM conteo_anotaciones x LEFT JOIN conteo_zonas z ON z.id = x.zona_id LEFT JOIN sucursal_ubicaciones u ON u.id = x.ubicacion_id
         WHERE x.conteo_id = p_conteo_id AND x.anulada_at IS NULL GROUP BY 1)
      SELECT coalesce(json_agg(json_build_object('producto', p.nombre, 'presentacion', i.presentacion, 'lote', i.lote, 'vence', i.fecha_vencimiento, 'vencidos', i.is_vencidos,
               'zonas', a.zonas, 'estantes', a.estantes, 'precios', a.precios, 'existencia', i.sistema_cantidad, 'contado', i.fisico_cantidad, 'primer_conteo', i.fisico_primer_conteo, 'diferencia', i.diferencia,
               'valor', CASE WHEN v_monto THEN round((i.diferencia * k.costo_unitario)::numeric, 2) END, 'motivo', m.nombre, 'motivo_nota', i.motivo_nota,
               'conto', c.nombre_corto, 'reconto', r.nombre_corto, 'contado_el', coalesce(i.recontado_at, i.contado_at)) ORDER BY p.nombre, i.lote, i.id), '[]'::json)
        FROM conteo_inventario_items i JOIN products p ON p.id = i.erp_product_id LEFT JOIN a ON a.item_id = i.id LEFT JOIN conteo_inventario_costos k ON k.item_id = i.id
        LEFT JOIN conteo_motivos m ON m.clave = i.motivo LEFT JOIN employees c ON c.id = i.contado_por LEFT JOIN employees r ON r.id = i.recontado_por
       WHERE i.conteo_id = p_conteo_id));
END $$;

-- Un día sin aprobar: se le avisa una vez a quien puede hacerlo. De 8 a 5.
-- `p_ahora` sólo sirve para probarla a otra hora.
CREATE FUNCTION public.avisar_conteos_sin_aprobar(p_ahora timestamptz DEFAULT now()) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE r record; v_dest uuid[]; v_n int := 0;
BEGIN
  IF (p_ahora AT TIME ZONE 'America/El_Salvador')::time NOT BETWEEN time '08:00' AND time '17:00' THEN RETURN 0; END IF;
  FOR r IN SELECT c.id, c.branch_id, c.finalizado_por, c.finalizado_at, b.name FROM conteos_inventario c JOIN branches b ON b.id = c.branch_id
            WHERE c.status = 'FINALIZADO' AND c.finalizado_at BETWEEN now() - interval '15 days' AND now() - interval '24 hours'
              AND NOT EXISTS (SELECT 1 FROM avisos_emitidos a WHERE a.clave = 'CONTEO_24H:' || c.id) LOOP
    SELECT array_agg(e.id) INTO v_dest FROM employees e JOIN roles o ON o.id = e.role_id JOIN role_permissions p ON p.role_id = e.role_id AND p.module_key = 'conteo_inventario' AND p.can_approve
     WHERE e.status = 'ACTIVO' AND o.name NOT LIKE 'QA%' AND (p.scope = 'ALL' OR e.branch_id = r.branch_id) AND e.id IS DISTINCT FROM r.finalizado_por AND NOT conteo_conto(r.id, e.id);
    CONTINUE WHEN v_dest IS NULL;
    PERFORM notify_employees(v_dest, 'CONTEO_SIN_APROBAR', r.name || ': conteo sin aprobar', 'El conteo se terminó hace más de un día. Revísalo para que la existencia quede al día.',
      '/conteo-inventario/' || r.id, jsonb_build_object('conteo_id', r.id, 'sucursal', r.name, 'desde', r.finalizado_at), true, r.branch_id::int);
    INSERT INTO avisos_emitidos (clave, recipient_id) VALUES ('CONTEO_24H:' || r.id, NULL) ON CONFLICT DO NOTHING;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

INSERT INTO public.avisos_clase (tipo, subtipo, clase, motivo) VALUES ('CONTEO_SIN_APROBAR', '', 'normal', 'inventario') ON CONFLICT DO NOTHING;
SELECT cron.schedule('avisar-conteos-sin-aprobar', '20 14-22 * * *', 'SELECT public.avisar_conteos_sin_aprobar()');
-- Los conteos cortos lo reemplazan; llevaba meses apagado.
SELECT cron.unschedule('crear-conteos-ciclicos-mensual') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'crear-conteos-ciclicos-mensual');

REVOKE EXECUTE ON FUNCTION public.avisar_conteos_sin_aprobar(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.avisar_conteos_sin_aprobar(timestamptz) TO service_role;
REVOKE EXECUTE ON FUNCTION public.conteo_corto_sugerir(bigint, integer), public.ubicaciones_ver(bigint), public.ubicaciones_guardar(bigint, jsonb), public.conteo_reporte(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_corto_sugerir(bigint, integer), public.ubicaciones_ver(bigint), public.ubicaciones_guardar(bigint, jsonb), public.conteo_reporte(uuid) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
