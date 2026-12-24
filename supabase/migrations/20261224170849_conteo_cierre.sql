SET lock_timeout = '5s';

-- Conteo por zonas, parte 3 (2026-12-22): finalizar con las zonas terminadas,
-- recontar con precio, motivo de cada diferencia y aprobar sin nada pendiente.

CREATE TABLE public.conteo_motivos (
  clave text PRIMARY KEY,
  nombre text NOT NULL,
  para text NOT NULL DEFAULT 'AMBOS' CHECK (para IN ('FALTA','SOBRA','AMBOS')),
  pide_nota boolean NOT NULL DEFAULT false,
  orden integer NOT NULL DEFAULT 0,
  activo boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.conteo_motivos (clave, nombre, para, pide_nota, orden) VALUES
  ('ROBO', 'Robo o pérdida', 'FALTA', false, 1),
  ('DANO', 'Dañado o roto', 'FALTA', false, 2),
  ('VENCIDO', 'Vencido y retirado', 'FALTA', false, 3),
  ('MAL_DESPACHADO', 'Mal despachado', 'AMBOS', false, 4),
  ('LOTE_EQUIVOCADO', 'Lote o presentación equivocada', 'AMBOS', false, 5),
  ('MAL_RECIBIDO', 'Llegó de más o de menos', 'AMBOS', false, 6),
  ('USO_INTERNO', 'Uso interno o muestra', 'FALTA', false, 7),
  ('SIN_EXPLICACION', 'No se encontró la causa', 'AMBOS', true, 8);
ALTER TABLE public.conteo_motivos ENABLE ROW LEVEL SECURITY;
CREATE POLICY bloqueo_global ON public.conteo_motivos AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY conteo_motivos_select ON public.conteo_motivos FOR SELECT TO authenticated USING ((SELECT public.auth_has_module_permission('conteo_inventario','can_view')));
REVOKE ALL ON public.conteo_motivos FROM anon, authenticated;
GRANT SELECT ON public.conteo_motivos TO authenticated;
GRANT ALL ON public.conteo_motivos TO service_role;

ALTER TABLE public.conteo_inventario_items
  ADD COLUMN IF NOT EXISTS motivo text REFERENCES public.conteo_motivos(clave),
  ADD COLUMN IF NOT EXISTS motivo_nota text,
  ADD COLUMN IF NOT EXISTS motivo_por uuid,
  ADD COLUMN IF NOT EXISTS motivo_at timestamptz;
CREATE INDEX IF NOT EXISTS conteo_items_motivo_idx ON public.conteo_inventario_items (motivo) WHERE motivo IS NOT NULL;

-- El motivo explica ESA diferencia: si pasa de faltar a sobrar, o a cuadrar, ya
-- no vale y se vuelve a pedir. Venga el cambio de un recuento o de una lectura.
CREATE FUNCTION public.conteo_motivo_caduca() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, extensions AS $$
BEGIN
  NEW.motivo := NULL; NEW.motivo_nota := NULL; NEW.motivo_por := NULL; NEW.motivo_at := NULL;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.conteo_motivo_caduca() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER conteo_motivo_caduca BEFORE UPDATE OF diferencia ON public.conteo_inventario_items FOR EACH ROW
  WHEN (OLD.motivo IS NOT NULL AND sign(coalesce(NEW.diferencia, 0)) <> sign(coalesce(OLD.diferencia, 0)))
  EXECUTE FUNCTION public.conteo_motivo_caduca();

-- Dónde está cada producto: se aprende al contar.
CREATE TABLE public.producto_ubicaciones (
  branch_id bigint NOT NULL REFERENCES public.branches(id),
  product_id integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  ubicacion_id bigint NOT NULL REFERENCES public.sucursal_ubicaciones(id) ON DELETE CASCADE,
  visto_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, product_id, ubicacion_id)
);
CREATE INDEX producto_ubicaciones_producto_idx ON public.producto_ubicaciones (product_id);
CREATE INDEX producto_ubicaciones_ubicacion_idx ON public.producto_ubicaciones (ubicacion_id);
ALTER TABLE public.producto_ubicaciones ENABLE ROW LEVEL SECURITY;
CREATE POLICY bloqueo_global ON public.producto_ubicaciones AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY producto_ubicaciones_select ON public.producto_ubicaciones FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('conteo_inventario','can_view'))
    AND ((SELECT public.auth_module_scope('conteo_inventario')) = 'ALL' OR branch_id = (SELECT public.auth_employee_branch_id())));
REVOKE ALL ON public.producto_ubicaciones FROM anon, authenticated;
GRANT SELECT ON public.producto_ubicaciones TO authenticated;
GRANT ALL ON public.producto_ubicaciones TO service_role;

-- Quién contó este renglón (o el conteo entero). Quien contó no recuenta ni aprueba.
CREATE FUNCTION public.conteo_conto(p_conteo uuid, p_quien uuid, p_item uuid DEFAULT NULL, p_con_recuento boolean DEFAULT true) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT p_quien IS NOT NULL AND (
    EXISTS (SELECT 1 FROM conteo_anotaciones a WHERE a.conteo_id = p_conteo AND a.contado_por = p_quien AND a.anulada_at IS NULL
              AND (p_item IS NULL OR a.item_id = p_item) AND (p_con_recuento OR NOT a.recuento))
    OR EXISTS (SELECT 1 FROM conteo_inventario_items i WHERE i.conteo_id = p_conteo AND i.contado_por = p_quien AND (p_item IS NULL OR i.id = p_item)
                 AND NOT EXISTS (SELECT 1 FROM conteo_anotaciones a WHERE a.item_id = i.id AND a.anulada_at IS NULL)));
$$;

-- Diferencias sin motivo. Un producto que cuadra entre sus lotes (se movió de un
-- lote a otro) no lo pide: no falta ni sobra nada.
CREATE FUNCTION public.conteo_sin_motivo(p_conteo_id uuid) RETURNS TABLE (item_id uuid)
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  WITH i AS MATERIALIZED (
    SELECT id, erp_product_id, is_vencidos, diferencia, motivo, substring(grupo_key FROM '^F(\d+)$')::int f
      FROM conteo_inventario_items WHERE conteo_id = p_conteo_id AND diferencia <> 0
  ), p AS (SELECT erp_product_id, is_vencidos FROM i GROUP BY 1, 2 HAVING bool_or(f IS NULL) OR sum(diferencia * f) <> 0)
  SELECT i.id FROM i JOIN p USING (erp_product_id, is_vencidos) WHERE i.motivo IS NULL;
$$;

CREATE FUNCTION public.conteo_poner_motivo(p_conteo_id uuid, p_items uuid[], p_motivo text, p_nota text DEFAULT NULL) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_view'); v_m conteo_motivos; v_n int;
BEGIN
  IF NOT (coalesce(auth_has_module_permission('conteo_inventario', 'can_approve'), false) OR coalesce(auth_has_module_permission('conteo_inventario_recontar', 'can_view'), false)) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT * INTO v_c FROM conteos_inventario WHERE id = p_conteo_id FOR KEY SHARE;
  IF v_c.status <> 'FINALIZADO' THEN RAISE EXCEPTION 'CONTEO_NO_ESTA_EN_REVISION'; END IF;
  SELECT * INTO v_m FROM conteo_motivos WHERE clave = p_motivo AND activo;
  IF NOT FOUND THEN RAISE EXCEPTION 'MOTIVO_INVALIDO'; END IF;
  IF v_m.pide_nota AND nullif(btrim(p_nota), '') IS NULL THEN RAISE EXCEPTION 'MOTIVO_PIDE_NOTA'; END IF;
  IF EXISTS (SELECT 1 FROM conteo_inventario_items i WHERE i.conteo_id = p_conteo_id AND i.id = ANY (p_items)
              AND ((v_m.para = 'FALTA' AND i.diferencia > 0) OR (v_m.para = 'SOBRA' AND i.diferencia < 0))) THEN RAISE EXCEPTION 'MOTIVO_NO_APLICA'; END IF;
  UPDATE conteo_inventario_items SET motivo = v_m.clave, motivo_nota = nullif(btrim(p_nota), ''), motivo_por = auth_employee_id(), motivo_at = now()
   WHERE conteo_id = p_conteo_id AND id = ANY (p_items) AND diferencia <> 0;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN json_build_object('puestos', v_n);
END $$;

-- Recontar. `p_partes`: [{cantidad, precio, precio_unidades, vencidos, ubicacion_id}];
-- varias cuando el lote tiene varios precios. Un recuento nuevo reemplaza al anterior.
CREATE FUNCTION public.conteo_recontar(p_item_id uuid, p_partes jsonb, p_nota text DEFAULT NULL, p_contado_el timestamptz DEFAULT NULL, p_reloj timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_i conteo_inventario_items; v_c conteos_inventario; v_yo uuid := auth_employee_id(); v_primero boolean; v_releer boolean := false; v_primer int;
  v_el timestamptz := least(coalesce(p_contado_el + CASE WHEN abs(extract(epoch FROM now() - p_reloj)) > 15 THEN now() - p_reloj ELSE interval '0' END, now()), now());
BEGIN
  IF jsonb_typeof(p_partes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_partes) NOT BETWEEN 1 AND 50
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_partes) x WHERE coalesce((x->>'cantidad')::int, -1) < 0) THEN RAISE EXCEPTION 'CANTIDAD_INVALIDA'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_partes) x WHERE nullif(x->>'precio', '') IS NOT NULL AND nullif(x->>'precio_unidades', '') IS NULL) THEN RAISE EXCEPTION 'PRECIO_SIN_EMPAQUE'; END IF;
  SELECT * INTO v_i FROM conteo_inventario_items WHERE id = p_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ITEM_NO_ENCONTRADO'; END IF;
  -- FOR UPDATE: dos recuentos del mismo producto a la vez no pueden creerse los dos «el primero».
  SELECT * INTO v_c FROM conteos_inventario WHERE id = v_i.conteo_id FOR UPDATE;
  IF v_c.status <> 'FINALIZADO' THEN RAISE EXCEPTION 'CONTEO_NO_ESTA_EN_REVISION'; END IF;
  IF NOT coalesce(auth_no_bloqueado(), false) OR NOT (coalesce(auth_has_module_permission('conteo_inventario', 'can_approve'), false) OR coalesce(auth_has_module_permission('conteo_inventario_recontar', 'can_view'), false)) THEN RAISE EXCEPTION 'SIN_PERMISO_RECUENTO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND v_c.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  -- Lo recuenta otra persona; si no hay, quien supervisa.
  IF conteo_conto(v_c.id, v_yo, p_item_id, false) AND NOT coalesce(auth_has_module_permission('conteo_inventario_recontar', 'can_view'), false) THEN RAISE EXCEPTION 'RECUENTO_MISMO_CONTADOR'; END IF;
  IF v_el < v_c.finalizado_at THEN v_el := now(); END IF;

  v_primero := NOT EXISTS (SELECT 1 FROM conteo_inventario_items o WHERE o.conteo_id = v_c.id AND o.erp_product_id = v_i.erp_product_id
                             AND o.is_vencidos = v_i.is_vencidos AND o.recontado_at IS NOT NULL);
  PERFORM 1 FROM conteo_inventario_items WHERE id = p_item_id FOR UPDATE;
  UPDATE conteo_anotaciones SET anulada_por = v_yo, anulada_at = now() WHERE item_id = p_item_id AND recuento AND anulada_at IS NULL;
  INSERT INTO conteo_anotaciones (clave, conteo_id, item_id, cantidad, precio_impreso, precio_unidades, ubicacion_id, vencido, recuento, contado_por, contado_el)
  SELECT gen_random_uuid(), v_c.id, p_item_id, (x->>'cantidad')::int, nullif(x->>'precio', '')::numeric, CASE WHEN nullif(x->>'precio', '') IS NOT NULL THEN (x->>'precio_unidades')::int END,
         (SELECT u.id FROM sucursal_ubicaciones u WHERE u.id = nullif(x->>'ubicacion_id', '')::bigint AND u.branch_id = v_c.branch_id),
         NOT v_i.is_vencidos AND (coalesce((x->>'vencidos')::boolean, false) OR coalesce(v_i.fecha_vencimiento < date_trunc('month', now() AT TIME ZONE 'America/El_Salvador')::date, false)), true, v_yo, v_el
    FROM jsonb_array_elements(p_partes) x;
  UPDATE conteo_inventario_items SET fisico_primer_conteo = coalesce(fisico_primer_conteo, fisico_cantidad), recontado_por = v_yo, recontado_at = v_el,
         nota = coalesce(nullif(btrim(p_nota), ''), nota) WHERE id = p_item_id RETURNING fisico_primer_conteo INTO v_primer;
  PERFORM conteo_rehacer_item(p_item_id);
  SELECT * INTO v_i FROM conteo_inventario_items WHERE id = p_item_id;
  INSERT INTO conteo_inventario_item_history (item_id, fisico_cantidad, sistema_cantidad, diferencia, estado_item, nota, contado_por, evento)
  VALUES (p_item_id, v_i.fisico_cantidad, v_i.sistema_cantidad, v_i.diferencia, 'CONTADO', coalesce(nullif(btrim(p_nota), ''), 'Recuento'), v_yo, 'RECUENTO');
  -- Los lotes que entraron después se traen con el primer recuento del producto.
  IF v_primero THEN v_releer := coalesce((conteo_recuento_lotes_nuevos(v_c.id, v_i.erp_product_id)->>'agregados')::int, 0) > 0; END IF;
  PERFORM recalcular_totales_conteo(v_c.id);
  RETURN jsonb_build_object('sistema_cantidad', v_i.sistema_cantidad, 'diferencia', v_i.diferencia, 'fisico_primer_conteo', v_primer,
    'por_recontar', v_i.por_recontar, 'en_cero', '[]'::jsonb, 'releer', v_releer);
END $$;

-- La de antes, para quien manda sólo la cantidad. Si el primer conteo tenía un
-- solo precio, ése sigue valiendo.
CREATE OR REPLACE FUNCTION public.recontar_conteo_item(p_item_id uuid, p_fisico_cantidad integer, p_nota text DEFAULT NULL::text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT conteo_recontar(p_item_id, (
    SELECT jsonb_build_array(jsonb_build_object('cantidad', p_fisico_cantidad, 'vencidos', coalesce(bool_or(a.vencido), false),
             'precio', CASE WHEN count(*) = count(a.precio_impreso) AND count(DISTINCT (a.precio_impreso, a.precio_unidades)) = 1 THEN min(a.precio_impreso) END,
             'precio_unidades', min(a.precio_unidades)))
      FROM conteo_anotaciones a WHERE a.item_id = p_item_id AND a.anulada_at IS NULL AND NOT a.recuento), p_nota);
$$;

-- Lo que falta para aprobar. `clave` es la misma que lanza la aprobación.
-- Producto con un lote recontado y otros no. Al aprobar, los otros quedaban en
-- 0 sin que nadie lo viera: ahora se recuentan o se cierran a propósito
-- (cerrar_producto_recuento: vacío = 0). Lo contado sin zonas sigue igual.
CREATE FUNCTION public.conteo_a_medias(p_conteo_id uuid) RETURNS TABLE (item_id uuid)
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  WITH i AS MATERIALIZED (SELECT id, erp_product_id, is_vencidos, recontado_at, fisico_cantidad FROM conteo_inventario_items WHERE conteo_id = p_conteo_id),
  p AS (SELECT erp_product_id, is_vencidos FROM i GROUP BY 1, 2 HAVING bool_or(recontado_at IS NOT NULL) AND NOT bool_and(recontado_at IS NOT NULL))
  SELECT i.id FROM i JOIN p USING (erp_product_id, is_vencidos)
   WHERE i.recontado_at IS NULL AND i.fisico_cantidad IS DISTINCT FROM 0 AND EXISTS (SELECT 1 FROM conteo_anotaciones a WHERE a.conteo_id = p_conteo_id);
$$;

CREATE FUNCTION public.conteo_pendiente_para_aprobar(p_conteo_id uuid) RETURNS TABLE (clave text, cuantos integer)
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT * FROM (
    SELECT 'FALTAN_LECTURAS'::text k, count(*)::int n FROM conteo_inventario_items WHERE conteo_id = p_conteo_id AND existencia_al IS NOT NULL AND asentado_at IS NULL
    UNION ALL SELECT 'POR_RECONTAR', count(*)::int FROM conteo_inventario_items WHERE conteo_id = p_conteo_id AND por_recontar IS NOT NULL AND (asentado_at IS NOT NULL OR existencia_al IS NULL)
    UNION ALL SELECT 'RECUENTO_A_MEDIAS', count(*)::int FROM conteo_a_medias(p_conteo_id)
    -- Lo que espera lectura puede cuadrar solo: todavía no se le pide nada a nadie.
    UNION ALL SELECT 'FALTA_MOTIVO', count(*)::int FROM conteo_sin_motivo(p_conteo_id) s JOIN conteo_inventario_items i ON i.id = s.item_id
     WHERE i.asentado_at IS NOT NULL OR i.existencia_al IS NULL) x WHERE n > 0;
$$;

-- Todo lo que la pantalla de revisión necesita. Al abrirla se completa lo que
-- ya se pudo leer: lo provisional se resuelve solo.
CREATE FUNCTION public.conteo_revision(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_view'); v_yo uuid := auth_employee_id(); v_lec json; v_ver boolean; v_aprueba boolean;
BEGIN
  v_lec := conteo_asentar(p_conteo_id);
  v_ver := conteo_puede_ver_sistema(p_conteo_id);
  v_aprueba := coalesce(auth_has_module_permission('conteo_inventario', 'can_approve'), false);
  IF v_c.status = 'FINALIZADO' THEN PERFORM recalcular_totales_conteo(p_conteo_id); END IF;
  RETURN json_build_object(
    'estado', v_c.status, 'lectura', v_lec,
    'zonas_sin_terminar', (SELECT coalesce(json_agg(z.nombre ORDER BY z.orden, z.id), '[]'::json) FROM conteo_zonas z WHERE z.conteo_id = p_conteo_id AND z.estado <> 'LISTA'),
    'pendiente', CASE WHEN v_c.status = 'FINALIZADO' THEN (SELECT coalesce(json_agg(json_build_object('clave', q.clave, 'cuantos', q.cuantos)), '[]'::json) FROM conteo_pendiente_para_aprobar(p_conteo_id) q) ELSE '[]'::json END,
    'puede_aprobar', v_aprueba AND v_c.status = 'FINALIZADO' AND v_yo IS DISTINCT FROM v_c.finalizado_por AND NOT conteo_conto(p_conteo_id, v_yo),
    'no_aprueba_porque', CASE WHEN NOT v_aprueba THEN 'SIN_PERMISO' WHEN v_yo = v_c.finalizado_por THEN 'APROBADOR_ES_QUIEN_FINALIZO' WHEN conteo_conto(p_conteo_id, v_yo) THEN 'APROBADOR_CONTO' END,
    'personas', (SELECT coalesce(json_agg(json_build_object('id', e.id, 'nombre', e.nombre_corto, 'photo_url', e.photo_url, 'contados', x.n) ORDER BY x.n DESC), '[]'::json)
                   FROM (SELECT contado_por q, count(DISTINCT item_id) n FROM conteo_anotaciones WHERE conteo_id = p_conteo_id AND anulada_at IS NULL GROUP BY 1) x JOIN employees e ON e.id = x.q),
    'por_atender', CASE WHEN v_ver AND v_c.status = 'FINALIZADO' THEN (
      SELECT coalesce(json_agg(json_build_object('item_id', i.id, 'producto_id', i.erp_product_id, 'producto', p.nombre, 'presentacion', i.presentacion, 'lote', i.lote, 'vence', i.fecha_vencimiento,
               'vencidos', i.is_vencidos, 'sistema', i.sistema_cantidad, 'fisico', i.fisico_cantidad, 'diferencia', i.diferencia, 'por_recontar', i.por_recontar, 'falta_motivo', s.item_id IS NOT NULL AND m.item_id IS NULL, 'recuento_a_medias', m.item_id IS NOT NULL)
             ORDER BY p.nombre, i.lote), '[]'::json)
        FROM conteo_inventario_items i JOIN products p ON p.id = i.erp_product_id LEFT JOIN conteo_sin_motivo(p_conteo_id) s ON s.item_id = i.id LEFT JOIN conteo_a_medias(p_conteo_id) m ON m.item_id = i.id
       WHERE i.conteo_id = p_conteo_id AND (m.item_id IS NOT NULL OR ((i.por_recontar IS NOT NULL OR s.item_id IS NOT NULL) AND (i.asentado_at IS NOT NULL OR i.existencia_al IS NULL)))) ELSE '[]'::json END,
    'motivos', (SELECT json_agg(json_build_object('clave', m.clave, 'nombre', m.nombre, 'para', m.para, 'pide_nota', m.pide_nota) ORDER BY m.orden) FROM conteo_motivos m WHERE m.activo));
END $$;

-- Lo vencido que se encontró en existencia normal: se aparta con el retiro que
-- ya existe, después de aprobar.
CREATE FUNCTION public.conteo_vencidos_por_apartar(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_abrir_puerta(p_conteo_id, 'can_view');
BEGIN
  RETURN (SELECT coalesce(json_agg(json_build_object('item_id', i.id, 'producto_id', i.erp_product_id, 'producto', p.nombre, 'foto', p.foto_url, 'presentacion', i.presentacion,
            'lote', i.lote, 'vence', i.fecha_vencimiento, 'cantidad', a.n) ORDER BY p.nombre, i.lote), '[]'::json)
    FROM (SELECT x.item_id, sum(x.cantidad)::int n FROM conteo_anotaciones x WHERE x.conteo_id = v_c.id AND x.anulada_at IS NULL AND x.vencido
             AND x.recuento = EXISTS (SELECT 1 FROM conteo_anotaciones o WHERE o.item_id = x.item_id AND o.recuento AND o.anulada_at IS NULL)
           GROUP BY 1 HAVING sum(x.cantidad) > 0) a
    JOIN conteo_inventario_items i ON i.id = a.item_id JOIN products p ON p.id = i.erp_product_id);
END $$;

-- Al aprobar: los precios de cada lote y dónde está cada producto, de lo contado.
CREATE FUNCTION public.conteo_partes_de_precio(p_conteo_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' SET enable_nestloop = off AS $$
-- Sin ir renglón por renglón: con 4,000 tardaba más de un minuto.
BEGIN
  RETURN (
  WITH i AS MATERIALIZED (
    SELECT i.id, i.erp_product_id pid, lote_normal(i.lote) lote, i.fecha_vencimiento vence, i.is_vencidos venc, i.fisico_cantidad fis, coalesce(i.recontado_at, i.contado_at) cuando,
           coalesce(substring(i.grupo_key FROM '^F(\d+)$')::int, substring(i.detalle FROM '^\s*1\s*[xX]\s*(\d+)\s*$')::int) f,
           EXISTS (SELECT 1 FROM conteo_inventario_item_history h WHERE h.item_id = i.id AND h.evento = 'CIERRE') sin_medir
      FROM conteo_inventario_items i WHERE i.conteo_id = p_conteo_id
  ), l AS (   -- el lote entero contado y con su contenido conocido, o no se toca
    SELECT pid, lote, venc, min(vence) vence, max(cuando) cuando FROM i GROUP BY 1, 2, 3
    HAVING bool_and(fis IS NOT NULL AND f IS NOT NULL AND NOT sin_medir AND cuando IS NOT NULL)
  ), a AS MATERIALIZED (
    SELECT a.*, bool_or(a.recuento) OVER (PARTITION BY a.item_id) hay_rec FROM conteo_anotaciones a WHERE a.conteo_id = p_conteo_id AND a.anulada_at IS NULL
  ), partes AS (
    SELECT i.pid, i.lote, i.venc, a.precio_impreso precio, a.precio_unidades pu, sum(a.cantidad * i.f) u, (array_agg(a.contado_por ORDER BY a.contado_el DESC))[1] por
      FROM a JOIN i ON i.id = a.item_id WHERE a.recuento = a.hay_rec GROUP BY 1, 2, 3, 4, 5
    UNION ALL
    SELECT i.pid, i.lote, i.venc, NULL, NULL, i.fis * i.f, NULL FROM i WHERE i.fis IS NOT NULL AND NOT EXISTS (SELECT 1 FROM a WHERE a.item_id = i.id)
  )
  SELECT jsonb_agg(jsonb_build_object('producto', l.pid, 'lote', l.lote, 'vence', l.vence, 'vencidos', l.venc, 'precio', CASE WHEN q.u > 0 THEN q.precio END,
           'precio_unidades', CASE WHEN q.u > 0 THEN q.pu END, 'unidades', q.u, 'contado_at', l.cuando, 'por', q.por))
    FROM partes q JOIN l USING (pid, lote, venc));
END $$;

CREATE FUNCTION public.conteo_guardar_lo_aprendido(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql SET search_path = public, extensions SET plan_cache_mode = 'force_custom_plan' AS $$
DECLARE v_c conteos_inventario; v_filas jsonb; v_res json;
BEGIN
  SELECT * INTO v_c FROM conteos_inventario WHERE id = p_conteo_id;
  v_filas := conteo_partes_de_precio(p_conteo_id);
  IF v_filas IS NOT NULL THEN v_res := lote_precios_fijar_por_conteo('conteo', p_conteo_id, v_c.branch_id, v_filas); END IF;

  -- Donde se vio esta vez; lo que no se volvió a ver en su estante se quita.
  WITH v AS (SELECT DISTINCT i.erp_product_id pid, a.ubicacion_id u FROM conteo_anotaciones a JOIN conteo_inventario_items i ON i.id = a.item_id
              WHERE a.conteo_id = p_conteo_id AND a.anulada_at IS NULL AND a.ubicacion_id IS NOT NULL AND a.cantidad > 0),
       d AS (DELETE FROM producto_ubicaciones o USING (SELECT DISTINCT pid FROM v) x WHERE o.branch_id = v_c.branch_id AND o.product_id = x.pid
               AND NOT EXISTS (SELECT 1 FROM v WHERE v.pid = o.product_id AND v.u = o.ubicacion_id))
  INSERT INTO producto_ubicaciones (branch_id, product_id, ubicacion_id, visto_at) SELECT v_c.branch_id, pid, u, now() FROM v
  ON CONFLICT (branch_id, product_id, ubicacion_id) DO UPDATE SET visto_at = EXCLUDED.visto_at;
  RETURN v_res;
END $$;

-- Las que ya existen: se cambia sólo lo necesario sobre su versión viva.
DO $mig$
DECLARE v text; c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES   -- las variables nuevas primero
    ('public.finalizar_conteo_inventario(uuid,boolean)', 'v_vacio uuid', $a$  v_bloqueos int;$a$, $n$  v_bloqueos int; v_vacio uuid;$n$),
    ('public._conteo_cerrar_recuento(uuid,integer,boolean,text)', 'r record;', $a$  v_n int;$a$, $n$  v_n int; r record;$n$),
    ('public.aprobar_conteo_inventario(uuid,text)', 'v_falta text', $a$  v_movs int;$a$, $n$  v_movs int; v_falta text;$n$),
    ('public.finalizar_conteo_inventario(uuid,boolean)', 'ZONAS_SIN_TERMINAR', $a$  -- El lote vacío de un producto contado cuenta como 0$a$,
$n$  IF EXISTS (SELECT 1 FROM public.conteo_zonas z WHERE z.conteo_id = p_conteo_id AND z.estado <> 'LISTA') THEN
    RAISE EXCEPTION 'ZONAS_SIN_TERMINAR';
  END IF;

  -- El lote vacío de un producto contado cuenta como 0$n$),
    ('public.finalizar_conteo_inventario(uuid,boolean)', 'Vacío: con la existencia de su hora', $a$  -- Se mide ANTES de cerrar pendientes como cero$a$,
$n$  -- Vacío: con la existencia de su hora, igual que lo anotado.
  FOR v_vacio IN SELECT i.id FROM public.conteo_inventario_items i
                  WHERE i.conteo_id = p_conteo_id AND i.fisico_cantidad = 0 AND i.contado_at = now()
                    AND NOT EXISTS (SELECT 1 FROM public.conteo_anotaciones a WHERE a.item_id = i.id AND a.anulada_at IS NULL)
                    AND EXISTS (SELECT 1 FROM public.conteo_anotaciones a WHERE a.conteo_id = p_conteo_id) LOOP
    INSERT INTO public.conteo_anotaciones (clave, conteo_id, item_id, cantidad, contado_por, contado_el)
    VALUES (gen_random_uuid(), p_conteo_id, v_vacio, 0, public.auth_employee_id(), now());
    PERFORM public.conteo_rehacer_item(v_vacio);
  END LOOP;

  -- Se mide ANTES de cerrar pendientes como cero$n$),
    ('public._conteo_cerrar_recuento(uuid,integer,boolean,text)', 'conteo_anotaciones', $a$  RETURN v_n;$a$,
$n$  -- Queda anotado como recuento de quien recontó el producto.
  FOR r IN SELECT i.id, q.por, q.at FROM public.conteo_inventario_items i
             CROSS JOIN LATERAL (SELECT a.contado_por por, a.contado_el at FROM public.conteo_anotaciones a JOIN public.conteo_inventario_items o ON o.id = a.item_id
                                  WHERE o.conteo_id = i.conteo_id AND o.erp_product_id = i.erp_product_id AND o.is_vencidos = i.is_vencidos AND a.recuento AND a.anulada_at IS NULL
                                  ORDER BY a.contado_el DESC LIMIT 1) q
            WHERE v_n > 0 AND i.conteo_id = p_conteo_id AND i.fisico_cantidad = 0 AND i.recontado_at = now()
              AND NOT EXISTS (SELECT 1 FROM public.conteo_anotaciones a WHERE a.item_id = i.id AND a.recuento AND a.anulada_at IS NULL) LOOP
    INSERT INTO public.conteo_anotaciones (clave, conteo_id, item_id, cantidad, recuento, contado_por, contado_el)
    VALUES (gen_random_uuid(), p_conteo_id, r.id, 0, true, r.por, now());
    PERFORM public.conteo_rehacer_item(r.id);
  END LOOP;
  RETURN v_n;$n$),
    ('public.aprobar_conteo_inventario(uuid,text)', 'APROBADOR_CONTO', $a$  IF v_conteo.aplica_en_caja AND EXISTS (
       SELECT 1 FROM public.conteos_inventario$a$,
$n$  IF public.conteo_conto(p_conteo_id, v_actor) THEN
    RAISE EXCEPTION 'APROBADOR_CONTO';
  END IF;
  IF v_conteo.aplica_en_caja AND EXISTS (
       SELECT 1 FROM public.conteos_inventario$n$),
    ('public.aprobar_conteo_inventario(uuid,text)', 'NOT EXISTS (SELECT 1 FROM public.conteo_anotaciones', $a$  IF public._conteo_cerrar_recuento(p_conteo_id, NULL, NULL,$a$,
$n$  -- Por zonas no se cierra solo: conteo_a_medias lo frena abajo.
  IF NOT EXISTS (SELECT 1 FROM public.conteo_anotaciones WHERE conteo_id = p_conteo_id) AND public._conteo_cerrar_recuento(p_conteo_id, NULL, NULL,$n$),
    ('public.aprobar_conteo_inventario(uuid,text)', 'conteo_pendiente_para_aprobar', $a$  UPDATE public.conteos_inventario
  SET status = 'CERRADO'$a$,
$n$  PERFORM public.conteo_asentar(p_conteo_id, 5000);
  SELECT q.clave INTO v_falta FROM public.conteo_pendiente_para_aprobar(p_conteo_id) q LIMIT 1;
  IF v_falta IS NOT NULL THEN RAISE EXCEPTION '%', v_falta; END IF;
  PERFORM public.recalcular_totales_conteo(p_conteo_id);

  UPDATE public.conteos_inventario
  SET status = 'CERRADO'$n$),
    ('public.aprobar_conteo_inventario(uuid,text)', 'conteo_guardar_lo_aprendido', $a$  IF v_conteo.aplica_en_caja THEN
    v_movs$a$,
$n$  IF EXISTS (SELECT 1 FROM public.conteo_anotaciones WHERE conteo_id = p_conteo_id) THEN
    PERFORM public.conteo_guardar_lo_aprendido(p_conteo_id);
  END IF;

  IF v_conteo.aplica_en_caja THEN
    v_movs$n$)
  ) t(fn, marca, a, n) LOOP
    v := pg_get_functiondef(c.fn::regprocedure);
    CONTINUE WHEN position(c.marca IN v) > 0;
    IF (length(v) - length(replace(v, c.a, ''))) / length(c.a) <> 1 THEN RAISE EXCEPTION '% cambió (%)', c.fn, c.marca; END IF;
    EXECUTE replace(v, c.a, c.n);
  END LOOP;
END $mig$;

REVOKE EXECUTE ON FUNCTION public.conteo_conto(uuid, uuid, uuid, boolean), public.conteo_sin_motivo(uuid), public.conteo_a_medias(uuid), public.conteo_pendiente_para_aprobar(uuid), public.conteo_guardar_lo_aprendido(uuid), public.conteo_partes_de_precio(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.conteo_poner_motivo(uuid, uuid[], text, text), public.conteo_recontar(uuid, jsonb, text, timestamptz, timestamptz), public.conteo_revision(uuid), public.conteo_vencidos_por_apartar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_poner_motivo(uuid, uuid[], text, text), public.conteo_recontar(uuid, jsonb, text, timestamptz, timestamptz), public.conteo_revision(uuid), public.conteo_vencidos_por_apartar(uuid) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';

-- Un conteo recién abierto todavía no está en las estadísticas de la tabla: el
-- plan espera un renglón y encuentra 4,000. Con renglón por renglón, terminar
-- un conteo total tardaba 20 segundos.
ALTER FUNCTION public.conteo_lineas_netas(uuid) SET enable_nestloop = off;
ALTER FUNCTION public.conteo_cifras_por_producto(uuid) SET enable_nestloop = off;
ALTER FUNCTION public.recalcular_totales_conteo(uuid) SET enable_nestloop = off;
ALTER FUNCTION public.conteo_caja_plan(uuid) SET enable_nestloop = off;

-- jsonb-agg: `conteo_partes_de_precio` no va al navegador: lo recibe `lote_precios_fijar_por_conteo`, que pide jsonb, una vez por conteo aprobado.
