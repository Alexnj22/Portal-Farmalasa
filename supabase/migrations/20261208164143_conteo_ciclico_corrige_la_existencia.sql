SET lock_timeout = '5s';

-- El conteo cíclico programado también corrige la existencia al aprobarse
-- (decisión del usuario, 2026-12-08, opción «B»: igual que el conteo total).
-- Lo que se cuenta con su lote real sale de GENERICO y entra a ese lote, y lo
-- que sobra o falta se ajusta. Para eso el conteo tiene que ser por lote y EN
-- VIVO (lo exige `crear_conteo_inventario`: CAJA_REQUIERE_LOTE_EN_VIVO), y los
-- renglones se agrupan igual que ahí (`grupo_key`), porque la aplicación los
-- lee así. Una sucursal con un conteo que ajusta y todavía no terminó de
-- aplicarse no recibe otro: la diferencia entraría dos veces.
-- Parte de la definición VIVA del 2026-12-08.

CREATE OR REPLACE FUNCTION public.crear_conteos_ciclicos_programados()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r record;
  v_conteo_id uuid;
  v_ids int[];
  v_composicion jsonb;
  v_creados jsonb := '[]'::jsonb;
  v_saltados jsonb := '[]'::jsonb;
BEGIN
  FOR r IN
    SELECT b.id, b.name, b.conteo_ciclico_tamano AS tamano
    FROM public.branches b
    WHERE b.conteo_ciclico_activo = true
      AND EXISTS (SELECT 1 FROM public.erp_sucursal_map m WHERE m.branch_id = b.id)
    ORDER BY b.id
  LOOP
    -- Una sucursal con un conteo abierto no recibe otro: se pisarían leyendo el
    -- mismo stock en vivo. Se salta y queda registrado, no se rompe la corrida.
    IF EXISTS (SELECT 1 FROM public.conteos_inventario
               WHERE branch_id = r.id AND status IN ('BORRADOR','EN_PROGRESO')) THEN
      v_saltados := v_saltados || jsonb_build_object('branch', r.name, 'motivo', 'conteo_abierto');
      CONTINUE;
    END IF;
    -- Ni con uno que ajusta y todavía no terminó de aplicarse.
    IF EXISTS (SELECT 1 FROM public.conteos_inventario
               WHERE branch_id = r.id AND aplica_en_caja
                 AND (status = 'FINALIZADO' OR caja_estado = 'EN_COLA')) THEN
      v_saltados := v_saltados || jsonb_build_object('branch', r.name, 'motivo', 'ajuste_por_aplicar');
      CONTINUE;
    END IF;

    SELECT array_agg(s.erp_product_id), jsonb_object_agg(s.segmento, s.n)
    INTO v_ids, v_composicion
    FROM (
      SELECT erp_product_id, segmento, count(*) OVER (PARTITION BY segmento) n
      FROM public.seleccionar_muestra_ciclica(r.id, r.tamano)
    ) s;

    IF v_ids IS NULL THEN
      v_saltados := v_saltados || jsonb_build_object('branch', r.name, 'motivo', 'muestra_vacia');
      CONTINUE;
    END IF;

    -- created_by queda NULL: no hay empleado detrás, lo creó el sistema. El
    -- scope_filter deja constancia de eso y de cómo se sorteó.
    INSERT INTO public.conteos_inventario (branch_id, created_by, scope_type, scope_filter, incluye_vencidos, status,
                                           modo, fuente_sistema, aplica_en_caja)
    VALUES (r.id, NULL, 'CICLICO',
            jsonb_build_object('tamano', r.tamano, 'composicion', v_composicion,
                               'productos', array_length(v_ids, 1), 'programado', true),
            true, 'EN_PROGRESO', 'LOTE', 'VIVO', true)
    RETURNING id INTO v_conteo_id;

    -- Los renglones, agrupados igual que `crear_conteo_inventario` (modo LOTE).
    INSERT INTO public.conteo_inventario_items (
      conteo_id, erp_product_id, source_inventory_id, source_sync_key,
      presentacion, detalle, lote, fecha_vencimiento, is_vencidos,
      sistema_cantidad, sistema_inicial, costo_unitario, grupo_key)
    SELECT
      v_conteo_id,
      s.erp_product_id,
      CASE WHEN count(*) = 1 THEN min(s.inv_id) END,
      CASE WHEN count(*) = 1 THEN min(s.sync_key) END,
      (array_agg(s.presentacion ORDER BY s.cantidad DESC, s.presentacion))[1],
      (array_agg(s.detalle      ORDER BY s.cantidad DESC, s.presentacion))[1],
      s.g_lote,
      s.g_fecha,
      s.is_vencidos,
      sum(s.cantidad)::int,
      sum(s.cantidad)::int,
      public.conteo_costo_unitario(
        s.erp_product_id,
        (array_agg(s.presentacion ORDER BY s.cantidad DESC, s.presentacion))[1]),
      s.gkey
    FROM (
      SELECT i.id AS inv_id, i.sync_key, i.erp_product_id, i.presentacion, i.detalle,
             i.cantidad, i.is_vencidos, i.lote AS g_lote, i.fecha_vencimiento AS g_fecha,
             COALESCE(g.grupo_key, 'P:' || upper(btrim(COALESCE(i.presentacion, '')))) AS gkey
      FROM public.inventory i
      JOIN public.erp_sucursal_map m ON m.erp_sucursal_id = i.erp_sucursal_id AND m.branch_id = r.id
      LEFT JOIN public.conteo_presentacion_grupo g
             ON g.product_id = i.erp_product_id
            AND g.pres_key = upper(btrim(COALESCE(i.presentacion, '')))
      WHERE i.erp_product_id = ANY(v_ids)
    ) s
    GROUP BY s.erp_product_id, s.is_vencidos, s.gkey, s.g_lote, s.g_fecha;

    -- Crear el conteo y no avisarle a nadie lo dejaría esperando a que alguien
    -- entre a mirar.
    -- El título lleva la sala y el mes (24-sep); la tarjeta dibuja cuántos y
    -- de qué clase son.
    PERFORM public.notify_branch(
      r.id::int,
      'CONTEO_CICLICO',
      r.name || ' · Conteo cíclico de ' || (ARRAY['enero','febrero','marzo','abril','mayo','junio','julio',
            'agosto','septiembre','octubre','noviembre','diciembre'])
            [extract(month from (now() AT TIME ZONE 'America/El_Salvador'))::int],
      format('Ya está listo el conteo de %s productos de este mes. Se cuenta a ciegas: anota lo que ves en el estante.', array_length(v_ids, 1)),
      '/conteo-inventario/' || v_conteo_id::text,
      jsonb_build_object('conteo_id', v_conteo_id, 'composicion', v_composicion,
                         'sala', r.name, 'productos', array_length(v_ids, 1)),
      true
    );

    v_creados := v_creados || jsonb_build_object(
      'branch', r.name, 'conteo_id', v_conteo_id,
      'productos', array_length(v_ids, 1), 'composicion', v_composicion);
  END LOOP;

  RETURN jsonb_build_object('creados', v_creados, 'saltados', v_saltados, 'at', now());
END;
$function$;
