SET lock_timeout = '5s';

-- Un inventario inicial carga primero UN producto (2026-12-24). El resto no se
-- autoriza hasta que alguien confirma que lo vio bien en la caja. Al terminar
-- se compara la caja con lo contado, sin el área de vencidos; comparar no
-- corrige nada.
ALTER TABLE public.conteo_caja_ubicacion_en_cero
  ADD COLUMN primero_id uuid REFERENCES public.conteo_caja_movimiento (id) ON DELETE SET NULL,
  ADD COLUMN confirmado_at timestamptz,
  ADD COLUMN confirmado_por uuid REFERENCES public.employees (id),
  ADD COLUMN comparado_at timestamptz,
  ADD COLUMN comparado jsonb;
CREATE INDEX conteo_caja_ubicacion_en_cero_primero ON public.conteo_caja_ubicacion_en_cero (primero_id);

-- El que va primero: con lote y vencimiento de verdad, de una sola línea y de
-- pocas unidades. Si no queda ninguno con lote, cualquiera de los que faltan.
CREATE FUNCTION public.conteo_caja_candidato_inicial(p_conteo_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $f$
  SELECT m.id FROM conteo_caja_movimiento m JOIN products p ON p.id = m.erp_product_id
    CROSS JOIN LATERAL (SELECT count(*) n, sum((x->>'unidades')::numeric) u,
             bool_and((x->>'unidades')::numeric > 0 AND NOT conteo_lote_es_generico(x->>'lote')
                      AND nullif(x->>'vence', '')::date > (now() AT TIME ZONE 'America/El_Salvador')::date + 31) bien
        FROM jsonb_array_elements(m.lineas) x) l
   WHERE m.conteo_id = p_conteo_id AND m.sentido = 'AJUSTE' AND m.estado = 'POR_AUTORIZAR' AND NOT m.is_vencidos
   ORDER BY (coalesce(p.regulado, false) AND coalesce(l.bien, false)) DESC, l.n, l.u, m.erp_product_id LIMIT 1;
$f$;

-- ¿El primero sigue en juego? Cerrado, devuelto o ya revertido, se elige otro.
CREATE FUNCTION public.conteo_caja_primero_vigente(p_movimiento_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $f$
  SELECT EXISTS (SELECT 1 FROM conteo_caja_movimiento m WHERE m.id = p_movimiento_id AND m.estado NOT IN ('POR_AUTORIZAR', 'DESCARTADO')
     AND NOT EXISTS (SELECT 1 FROM conteo_caja_movimiento r WHERE r.conteo_id = m.conteo_id AND r.erp_product_id = m.erp_product_id
                       AND r.is_vencidos = m.is_vencidos AND r.sentido = 'REVERSO' AND r.estado = 'HECHO'));
$f$;

CREATE FUNCTION public.conteo_caja_autorizar_primero(p_conteo_id uuid, p_movimiento_id uuid) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v_c conteos_inventario := conteo_caja_puerta(p_conteo_id, 'can_approve'); z conteo_caja_ubicacion_en_cero; v_a bigint; v_e numeric; v_s numeric; v_p int;
BEGIN
  IF NOT conteo_caja_es_inicial(p_conteo_id) THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  SELECT * INTO z FROM conteo_caja_ubicacion_en_cero q WHERE q.conteo_id = p_conteo_id FOR UPDATE;
  IF z.conteo_id IS NULL OR (z.empezo_at IS NULL AND coalesce(z.leida_at, '-infinity') <= now() - interval '2 minutes') THEN RAISE EXCEPTION 'FALTA_REVISAR_LA_CAJA'; END IF;
  IF z.confirmado_at IS NOT NULL OR conteo_caja_primero_vigente(z.primero_id) THEN
    RAISE EXCEPTION 'YA_HAY_UN_PRIMER_PRODUCTO'; END IF;
  IF EXISTS (SELECT 1 FROM conteo_caja_medidos_despues(p_conteo_id) q JOIN conteo_caja_movimiento m ON m.id = p_movimiento_id
              AND m.erp_product_id = q.producto_id AND m.is_vencidos = q.vencidos) THEN RAISE EXCEPTION 'HAY_UN_CONTEO_MAS_NUEVO'; END IF;
  IF p_movimiento_id IS DISTINCT FROM conteo_caja_candidato_inicial(p_conteo_id) THEN RAISE EXCEPTION 'CAMBIO_EL_PRIMER_PRODUCTO'; END IF;
  SELECT m.erp_product_id, coalesce(sum(u.n) FILTER (WHERE u.n > 0), 0), coalesce(-sum(u.n) FILTER (WHERE u.n < 0), 0) INTO v_p, v_e, v_s
    FROM conteo_caja_movimiento m CROSS JOIN LATERAL (SELECT (x->>'unidades')::numeric n FROM jsonb_array_elements(m.lineas) x) u WHERE m.id = p_movimiento_id GROUP BY 1;
  -- Uno solo, y se quiere ver ya: no espera el cierre.
  INSERT INTO conteo_caja_autorizaciones (conteo_id, tipo, productos, entran, salen, motivo, aunque_abierta, por)
  VALUES (p_conteo_id, 'APLICAR', 1, v_e, v_s, 'Primer producto, para revisarlo en la caja', true, auth_employee_id()) RETURNING id INTO v_a;
  UPDATE conteo_caja_movimiento SET estado = 'PENDIENTE', autorizacion_id = v_a, updated_at = now() WHERE id = p_movimiento_id;
  UPDATE conteo_caja_ubicacion_en_cero SET primero_id = p_movimiento_id WHERE conteo_id = p_conteo_id;
  PERFORM conteo_caja_recalcular(p_conteo_id);
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'CONTEO_CAJA_PRIMER_PRODUCTO', p_conteo_id::text, jsonb_build_object('producto', v_p, 'entran', v_e), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'productos', 1, 'empieza_ya', true);
END $f$;

-- Alguien lo miró en la caja y está bien. Queda quién y cuándo.
CREATE FUNCTION public.conteo_caja_confirmar_primero(p_conteo_id uuid, p_movimiento_id uuid) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v_c conteos_inventario := conteo_caja_puerta(p_conteo_id, 'can_approve'); v_p int;
BEGIN
  SELECT m.erp_product_id INTO v_p FROM conteo_caja_ubicacion_en_cero z JOIN conteo_caja_movimiento m ON m.id = z.primero_id
   WHERE z.conteo_id = p_conteo_id AND z.confirmado_at IS NULL AND m.id = p_movimiento_id AND m.estado = 'HECHO'
     AND NOT EXISTS (SELECT 1 FROM conteo_caja_movimiento r WHERE r.conteo_id = p_conteo_id AND r.erp_product_id = m.erp_product_id AND r.is_vencidos = m.is_vencidos AND r.sentido = 'REVERSO') FOR UPDATE OF z;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_HAY_QUE_CONFIRMAR'; END IF;
  UPDATE conteo_caja_ubicacion_en_cero SET confirmado_at = now(), confirmado_por = auth_employee_id() WHERE conteo_id = p_conteo_id;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'CONTEO_CAJA_PRIMER_PRODUCTO_CONFIRMADO', p_conteo_id::text, jsonb_build_object('producto', v_p), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true);
END $f$;

-- ¿Ya terminó de cargarse? Entonces toca comparar.
CREATE FUNCTION public.conteo_caja_por_comparar(p_conteo_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $f$
  SELECT conteo_caja_es_inicial(p_conteo_id)
     AND EXISTS (SELECT 1 FROM conteo_caja_ubicacion_en_cero z WHERE z.conteo_id = p_conteo_id AND z.confirmado_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM conteo_caja_movimiento m WHERE m.conteo_id = p_conteo_id AND m.estado IN ('POR_AUTORIZAR', 'PENDIENTE', 'APLICANDO'));
$f$;

-- `p_caja`: lo leído de la ubicación entera, {"<producto>": unidades}. Guarda
-- los que no coinciden, y también lo que está en la caja y nadie contó. Uno
-- revertido sí sale: está contado y en la caja ya no.
CREATE FUNCTION public.conteo_caja_comparar_inicial(p_conteo_id uuid, p_caja jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v_n int; v_mal jsonb;
BEGIN
  IF jsonb_typeof(p_caja) IS DISTINCT FROM 'object' OR NOT conteo_caja_es_inicial(p_conteo_id) THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  IF EXISTS (SELECT 1 FROM conteo_caja_movimiento m WHERE m.conteo_id = p_conteo_id AND m.estado IN ('PENDIENTE', 'APLICANDO')) THEN RAISE EXCEPTION 'SE_ESTA_APLICANDO'; END IF;
  WITH c AS (
    SELECT m.erp_product_id pid, sum((x->>'unidades')::numeric) contado FROM conteo_caja_movimiento m CROSS JOIN LATERAL jsonb_array_elements(m.lineas) x
     WHERE m.conteo_id = p_conteo_id AND m.sentido = 'AJUSTE' AND NOT m.is_vencidos GROUP BY 1
  ), k AS (SELECT e.key::int pid, e.value::numeric caja FROM jsonb_each_text(p_caja) e),
  j AS (SELECT pid, coalesce(c.contado, 0) contado, coalesce(k.caja, 0) caja FROM c FULL JOIN k USING (pid))
  SELECT count(*), coalesce(jsonb_agg(jsonb_build_object('producto_id', pid, 'contado', contado, 'caja', caja,
           'revertido', EXISTS (SELECT 1 FROM conteo_caja_movimiento r WHERE r.conteo_id = p_conteo_id AND r.erp_product_id = pid AND NOT r.is_vencidos AND r.sentido = 'REVERSO' AND r.estado = 'HECHO')) ORDER BY abs(caja - contado) DESC, pid) FILTER (WHERE caja <> contado), '[]'::jsonb)
    INTO v_n, v_mal FROM j;
  INSERT INTO conteo_caja_ubicacion_en_cero AS z (conteo_id, comparado_at, comparado) VALUES (p_conteo_id, now(), jsonb_build_object('productos', v_n, 'distintos', v_mal))
  ON CONFLICT (conteo_id) DO UPDATE SET comparado_at = EXCLUDED.comparado_at, comparado = EXCLUDED.comparado;
  RETURN jsonb_array_length(v_mal);
END $f$;

-- Lo que la pantalla necesita. Nulo en los demás conteos.
CREATE FUNCTION public.conteo_caja_inicial_ver(p_conteo_id uuid) RETURNS json
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $f$
  SELECT CASE WHEN conteo_caja_es_inicial(p_conteo_id) THEN (
    SELECT json_build_object(
      'estado', q.estado, 'confirmado_at', z.confirmado_at,
      'confirmado_por', (SELECT json_build_object('id', e.id, 'nombre', e.nombre_corto) FROM employees e WHERE e.id = z.confirmado_por),
      'movimiento_id', CASE WHEN q.estado = 'FALTA' THEN conteo_caja_candidato_inicial(p_conteo_id) ELSE z.primero_id END,
      'por_comparar', conteo_caja_por_comparar(p_conteo_id), 'comparado_at', k.at, 'comparados', k.dato->'productos',
      'distintos', (SELECT json_agg(json_build_object('producto_id', d->'producto_id', 'producto', pp.nombre, 'contado', d->'contado', 'caja', d->'caja', 'revertido', d->'revertido') ORDER BY n)
                      FROM jsonb_array_elements(k.dato->'distintos') WITH ORDINALITY t(d, n) LEFT JOIN products pp ON pp.id = (d->>'producto_id')::int))
      FROM (SELECT p_conteo_id id) b LEFT JOIN conteo_caja_ubicacion_en_cero z ON z.conteo_id = b.id
      LEFT JOIN conteo_caja_movimiento a ON a.id = z.primero_id
      CROSS JOIN LATERAL (SELECT CASE WHEN z.confirmado_at IS NOT NULL THEN 'CONFIRMADO' WHEN a.id IS NULL OR NOT conteo_caja_primero_vigente(a.id) THEN 'FALTA'
                                      WHEN a.estado = 'HECHO' THEN 'POR_CONFIRMAR' WHEN a.estado IN ('PENDIENTE', 'APLICANDO') THEN 'EN_COLA' ELSE 'CON_PROBLEMA' END estado) q
      -- Si después de comparar se movió algo, esa comparación ya no vale.
      LEFT JOIN LATERAL (SELECT z.comparado_at at, z.comparado dato WHERE NOT EXISTS (
        SELECT 1 FROM conteo_caja_movimiento m WHERE m.conteo_id = p_conteo_id AND m.updated_at > z.comparado_at)) k ON true) END;
$f$;

REVOKE EXECUTE ON FUNCTION public.conteo_caja_primero_vigente(uuid), public.conteo_caja_candidato_inicial(uuid), public.conteo_caja_autorizar_primero(uuid, uuid), public.conteo_caja_confirmar_primero(uuid, uuid),
  public.conteo_caja_por_comparar(uuid), public.conteo_caja_comparar_inicial(uuid, jsonb), public.conteo_caja_inicial_ver(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_caja_autorizar_primero(uuid, uuid), public.conteo_caja_confirmar_primero(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_caja_primero_vigente(uuid), public.conteo_caja_candidato_inicial(uuid), public.conteo_caja_autorizar_primero(uuid, uuid), public.conteo_caja_confirmar_primero(uuid, uuid),
  public.conteo_caja_por_comparar(uuid), public.conteo_caja_comparar_inicial(uuid, jsonb), public.conteo_caja_inicial_ver(uuid) TO service_role;

DO $m$
DECLARE r record; v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.conteo_caja_autorizar(uuid,integer,numeric,numeric,boolean)', $a$  -- Un inventario inicial: sólo con la existencia recién leída en la caja.$a$,
     $b$  -- Primero uno, y que alguien lo haya visto bien en la caja.
  IF conteo_caja_es_inicial(p_conteo_id) AND NOT EXISTS (SELECT 1 FROM conteo_caja_ubicacion_en_cero z WHERE z.conteo_id = p_conteo_id AND z.confirmado_at IS NOT NULL) THEN
    RAISE EXCEPTION 'FALTA_EL_PRIMER_PRODUCTO'; END IF;
  -- Un inventario inicial: sólo con la existencia recién leída en la caja.$b$),
    ('public.conteo_caja_resumen(uuid)', $a$'estado', v_c.caja_estado,$a$, $b$'estado', v_c.caja_estado, 'inicial', conteo_caja_inicial_ver(p_conteo_id),$b$),
    ('public.conteo_caja_reintentar(uuid,boolean)', $a$productos, entran, salen, motivo, por)$a$, $b$productos, entran, salen, motivo, aunque_abierta, por)$b$),
    ('public.conteo_caja_reintentar(uuid,boolean)', $a$ELSE 'Reintento' END, auth_employee_id())$a$, $b$ELSE 'Reintento' END,
          -- El primero de un inventario inicial se quiere ver ya: no espera el cierre.
          EXISTS (SELECT 1 FROM conteo_caja_ubicacion_en_cero z WHERE z.primero_id = m.id AND z.confirmado_at IS NULL), auth_employee_id())$b$)
  ) t(f, a, b) LOOP
    v := pg_get_functiondef(r.f::regprocedure);
    IF (length(v) - length(replace(v, r.a, ''))) / length(r.a) <> 1 THEN RAISE EXCEPTION '% cambió', r.f; END IF;
    EXECUTE replace(v, r.a, r.b);
  END LOOP;
END $m$;

NOTIFY pgrst, 'reload schema';
