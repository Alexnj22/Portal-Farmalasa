SET lock_timeout = '5s';

-- Las listas de sucursales se leen de un solo lugar. Con el valor por defecto
-- todo sigue igual.
ALTER TABLE public.branches ADD COLUMN oculta boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.branches.oculta IS 'En falso, sale en las listas de sucursales.';

-- Las listas se cortan en la política. La del enlace mira `branches` con las
-- mismas políticas.
ALTER POLICY branches_select ON public.branches USING (NOT oculta);
ALTER POLICY kiosk_read ON public.branches USING (NOT oculta);
ALTER POLICY erp_sucursal_map_auth_read ON public.erp_sucursal_map USING (branch_id IN (SELECT b.id FROM public.branches b));
-- Quién ve los conteos de cada sucursal.
CREATE POLICY conteos_sucursal_oculta ON public.conteos_inventario AS RESTRICTIVE FOR SELECT TO authenticated
  USING (branch_id IN (SELECT b.id FROM public.branches b) OR (SELECT public.inventario_inicial_dirige()));

DO $m$
DECLARE r record; v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.app_cliente_existencias(bigint)', $a$b.type = 'FARMACIA'$a$, $a$b.type = 'FARMACIA' AND NOT b.oculta$a$, 1),
    ('public.app_carrito_existencias(integer[])', $a$b.type = 'FARMACIA'$a$, $a$b.type = 'FARMACIA' AND NOT b.oculta$a$, 1),
    ('public.horario_de_farmacias(date,integer)', $a$b.type = 'FARMACIA'$a$, $a$b.type = 'FARMACIA' AND NOT b.oculta$a$, 1),
    ('public.farmacia_estado()', $a$b.type = 'FARMACIA'$a$, $a$b.type = 'FARMACIA' AND NOT b.oculta$a$, 2),
    ('public.aviso_ventana(uuid,timestamp with time zone,text,text,bigint)', $a$b.type = 'FARMACIA'$a$, $a$b.type = 'FARMACIA' AND NOT b.oculta$a$, 1),
    ('public.invitado_reserva_crear(jsonb)', $a$b.type = 'FARMACIA'$a$, $a$b.type = 'FARMACIA' AND NOT b.oculta$a$, 1),
    ('public.puntos_premio_apartar(bigint,integer)', $a$id = p_branch AND type = 'FARMACIA'$a$, $a$id = p_branch AND type = 'FARMACIA' AND NOT oculta$a$, 1),
    ('public.app_catalogo(text,integer,integer)', $a$NOT m.es_bodega$a$, $a$NOT m.es_bodega AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)$a$, 1),
    ('public.app_catalogo_mismo_principio(integer)', $a$NOT m.es_bodega$a$, $a$NOT m.es_bodega AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)$a$, 1),
    ('public.app_catalogo_producto(integer)', $a$NOT m.es_bodega$a$, $a$NOT m.es_bodega AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)$a$, 1),
    ('public.app_cliente_buscar_productos(text)', $a$NOT m.es_bodega$a$, $a$NOT m.es_bodega AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)$a$, 1),
    ('public.app_avisame_por_avisar(bigint[])', $a$NOT m.es_bodega$a$, $a$NOT m.es_bodega AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)$a$, 1),
    ('public.avisar_cierre_del_dia(date,boolean)', $a$em.branch_id = b.id AND NOT em.es_bodega$a$, $a$em.branch_id = b.id AND NOT em.es_bodega AND NOT b.oculta$a$, 2),
    ('public.aperturas_de_la_manana(date)', $a$em.branch_id = b.id AND NOT em.es_bodega$a$, $a$em.branch_id = b.id AND NOT em.es_bodega AND NOT b.oculta$a$, 1),
    ('public.resumen_sala_preparar(date)', $a$WHERE NOT m.es_bodega ORDER BY$a$, $a$WHERE NOT m.es_bodega AND NOT b.oculta ORDER BY$a$, 1),
    ('public.avisar_cuadre_antibioticos(date)', $a$b.type IN ('FARMACIA', 'BODEGA')$a$, $a$b.type IN ('FARMACIA', 'BODEGA') AND NOT b.oculta$a$, 3),
    ('public.tramos_sin_personal(date)', $a$b.type IN ('FARMACIA', 'BODEGA')$a$, $a$b.type IN ('FARMACIA', 'BODEGA') AND NOT b.oculta$a$, 1),
    ('public.calculate_stock_params(integer,integer[])', $a$(SELECT count(*) FROM erp_sucursal_map WHERE es_bodega = false)$a$, $a$(SELECT count(*) FROM erp_sucursal_map WHERE es_bodega = false AND branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta))$a$, 1),
    ('public.calculate_stock_params(integer,integer[])', $a$m.erp_sucursal_id = sp.erp_sucursal_id AND m.es_bodega = false
    WHERE sp.manual_at$a$, $a$m.erp_sucursal_id = sp.erp_sucursal_id AND m.es_bodega = false AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)
    WHERE sp.manual_at$a$, 1),
    ('public.cumplimiento_resumen()', $a$WHERE b.type IN ('FARMACIA', 'BODEGA')$a$, $a$WHERE NOT b.oculta AND b.type IN ('FARMACIA', 'BODEGA')$a$, 1),
    ('public.cumplimiento_retiro_a_todas(date,jsonb)', $a$WHERE b.type IN ('FARMACIA', 'BODEGA')$a$, $a$WHERE NOT b.oculta AND b.type IN ('FARMACIA', 'BODEGA')$a$, 1),
    ('public.congelar_metas_mes(text,boolean)', $a$FROM public.erp_sucursal_map m WHERE NOT m.es_bodega)$a$, $a$FROM public.erp_sucursal_map m WHERE NOT m.es_bodega AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta))$a$, 1),
    ('public.get_metas_dashboard(text)', $a$FROM public.erp_sucursal_map m WHERE NOT m.es_bodega)$a$, $a$FROM public.erp_sucursal_map m WHERE NOT m.es_bodega AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta))$a$, 1),
    ('public.familia_recalcular_minmax(bigint)', $a$WHERE NOT sm.es_bodega$a$, $a$WHERE NOT sm.es_bodega AND sm.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)$a$, 1),
    ('public.get_kiosk_boot_payload(uuid,uuid,date)', $a$SELECT id, name FROM public.branches ORDER BY name$a$, $a$SELECT id, name FROM public.branches WHERE NOT oculta ORDER BY name$a$, 1),
    ('public.inicio_alertas_operativas()', $a$WHERE (v_todas OR b.id = v_sala)$a$, $a$WHERE NOT b.oculta AND (v_todas OR b.id = v_sala)$a$, 1),
    ('public.crear_conteos_ciclicos_programados()', $a$WHERE b.conteo_ciclico_activo = true$a$, $a$WHERE NOT b.oculta AND b.conteo_ciclico_activo = true$a$, 1),
    ('public.notify_missing_roster()', $a$ON e.branch_id = b.id
     AND e.status = 'ACTIVO'$a$, $a$ON e.branch_id = b.id AND NOT b.oculta
     AND e.status = 'ACTIVO'$a$, 1),
    ('public.promociones_ciclo_diario()', $a$WHERE NOT m.es_bodega$a$, $a$WHERE NOT m.es_bodega AND NOT b.oculta$a$, 2),
    ('public.app_existencias_netas(integer[])', $a$NOT m.es_bodega$a$, $a$NOT m.es_bodega AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)$a$, 1),
    ('public.get_regulados_sin_lote(bigint,uuid)', $a$JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id
$a$, $a$JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)
$a$, 1),
    ('public.notificar_resolucion_traslado()', $a$WHERE v.erp_product_id = f.prod
$a$, $a$WHERE v.erp_product_id = f.prod
                     AND NOT EXISTS (SELECT 1 FROM public.branches b0 WHERE b0.id = sm.branch_id AND b0.oculta)
$a$, 1),
    ('public.revision_de_presentaciones()', $a$JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = v.suc
$a$, $a$JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = v.suc AND m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)
$a$, 1),
    ('public.trazabilidad_informe(text,bigint)', $a$AND l.erp_product_id = v_product AND l.lote = v_lote AND l.cantidad <> 0)$a$, $a$AND l.erp_product_id = v_product AND l.lote = v_lote AND l.cantidad <> 0 AND b.oculta IS NOT TRUE)$a$, 1),
    ('public.sync_inventory_batch(integer,boolean,jsonb)', $a$    sync_key          text
  )
)$a$, $a$    sync_key          text
  )
  WHERE NOT EXISTS (SELECT 1 FROM public.erp_sucursal_map m0 JOIN public.branches b0 ON b0.id = m0.branch_id
                     WHERE m0.erp_sucursal_id = p_erp_sucursal_id AND b0.oculta)
)$a$, 1),
    ('public.zero_out_product_all_branches(integer,text,text)', $a$FROM erp_sucursal_map m
  ON CONFLICT$a$, $a$FROM erp_sucursal_map m
  WHERE m.branch_id NOT IN (SELECT b0.id FROM public.branches b0 WHERE b0.oculta)
  ON CONFLICT$a$, 1)) t(fn, antes, despues, veces) LOOP
    v := pg_get_functiondef(r.fn::regprocedure);
    IF (length(v) - length(replace(v, r.antes, ''))) / length(r.antes) <> r.veces THEN RAISE EXCEPTION '% cambió: se revisa antes de aplicar', r.fn; END IF;
    EXECUTE replace(v, r.antes, r.despues);
  END LOOP;
END $m$;
NOTIFY pgrst, 'reload schema';
