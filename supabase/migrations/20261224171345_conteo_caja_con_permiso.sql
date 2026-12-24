SET lock_timeout = '5s';

-- Aprobar un conteo ya no basta para escribir en la caja (2026-12-22): cada
-- uno necesita su «aplicar en la caja», con los totales a la vista. Con tope
-- por minuto, freno en horas de venta y movimiento contrario.

CREATE TABLE public.conteo_caja_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  por_minuto integer NOT NULL DEFAULT 20 CHECK (por_minuto BETWEEN 1 AND 60),
  -- Hasta cuántos productos se pueden aplicar con la sucursal abierta (una prueba).
  maximo_abierta integer NOT NULL DEFAULT 5 CHECK (maximo_abierta BETWEEN 0 AND 50),
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.conteo_caja_config DEFAULT VALUES;
ALTER TABLE public.conteo_caja_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY conteo_caja_config_ver ON public.conteo_caja_config FOR SELECT TO authenticated
  USING ((SELECT auth_has_module_permission('conteo_inventario', 'can_view')));
CREATE POLICY bloqueo_global ON public.conteo_caja_config AS RESTRICTIVE FOR ALL USING ((SELECT auth_no_bloqueado()));

-- Quién mandó qué a la caja, y por qué. No se edita ni se borra.
CREATE TABLE public.conteo_caja_autorizaciones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conteo_id uuid NOT NULL REFERENCES public.conteos_inventario(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('APLICAR', 'DESCARTAR', 'REVERTIR')),
  productos integer NOT NULL,
  entran numeric NOT NULL,
  salen numeric NOT NULL,
  motivo text,
  aunque_abierta boolean NOT NULL DEFAULT false,
  por uuid NOT NULL REFERENCES public.employees(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (tipo = 'APLICAR' OR length(btrim(coalesce(motivo, ''))) >= 5)
);
CREATE INDEX conteo_caja_autorizaciones_conteo_idx ON public.conteo_caja_autorizaciones (conteo_id);
CREATE INDEX conteo_caja_autorizaciones_por_idx ON public.conteo_caja_autorizaciones (por);
ALTER TABLE public.conteo_caja_autorizaciones ENABLE ROW LEVEL SECURITY;
-- Se lee por conteo_caja_resumen, que revisa la sucursal.
CREATE POLICY conteo_caja_autorizaciones_servidor ON public.conteo_caja_autorizaciones FOR SELECT TO service_role USING (true);

ALTER TABLE public.conteo_caja_movimiento
  ADD COLUMN sentido text NOT NULL DEFAULT 'AJUSTE' CHECK (sentido IN ('AJUSTE', 'REVERSO')),
  ADD COLUMN autorizacion_id bigint REFERENCES public.conteo_caja_autorizaciones(id);
CREATE INDEX conteo_caja_movimiento_autorizacion_idx ON public.conteo_caja_movimiento (autorizacion_id);
ALTER TABLE public.conteo_caja_movimiento DROP CONSTRAINT conteo_caja_movimiento_estado_check;
ALTER TABLE public.conteo_caja_movimiento ADD CONSTRAINT conteo_caja_movimiento_estado_check
  CHECK (estado IN ('POR_AUTORIZAR', 'PENDIENTE', 'APLICANDO', 'HECHO', 'ERROR', 'INCIERTO', 'OMITIDO', 'DESCARTADO'));
-- La cola no admite nada sin autorización, venga de donde venga.
ALTER TABLE public.conteo_caja_movimiento ADD CONSTRAINT conteo_caja_movimiento_autorizado_check
  CHECK (estado NOT IN ('PENDIENTE', 'APLICANDO') OR autorizacion_id IS NOT NULL);
-- Un ajuste y un reverso por producto: ninguno de los dos entra dos veces.
ALTER TABLE public.conteo_caja_movimiento DROP CONSTRAINT conteo_caja_movimiento_conteo_id_erp_product_id_is_vencidos_key;
ALTER TABLE public.conteo_caja_movimiento ADD CONSTRAINT conteo_caja_movimiento_una_vez_uq UNIQUE (conteo_id, erp_product_id, is_vencidos, sentido);

DO $mig$
DECLARE c record; v text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('public.conteo_caja_encolar(uuid)', 'POR_AUTORIZAR', $a$ELSE 'PENDIENTE' END$a$, $n$ELSE 'POR_AUTORIZAR' END$n$),
    ('public.conteo_caja_encolar(uuid)', 'is_vencidos, sentido)', $a$ON CONFLICT (conteo_id, erp_product_id, is_vencidos)$a$, $n$ON CONFLICT (conteo_id, erp_product_id, is_vencidos, sentido)$n$),
    -- Lo que falta por autorizar también cuenta como pendiente: no se aprueba
    -- otro que corrija la caja encima. Descartado = resuelto.
    ('public.conteo_caja_recalcular(uuid)', 'POR_AUTORIZAR', $a$estado IN ('PENDIENTE','APLICANDO')$a$, $n$estado IN ('POR_AUTORIZAR','PENDIENTE','APLICANDO')$n$),
    ('public.conteo_caja_recalcular(uuid)', 'DESCARTADO', $a$bool_and(estado = 'HECHO')$a$, $n$bool_and(estado IN ('HECHO','DESCARTADO'))$n$),
    ('public.conteo_caja_tomar()', 'conteo_caja_se_puede', $a$  SELECT id INTO v_id FROM public.conteo_caja_movimiento
  WHERE estado = 'PENDIENTE'
  ORDER BY created_at, erp_product_id
  LIMIT 1 FOR UPDATE SKIP LOCKED;$a$,
$n$  -- Dos corridas a la vez no se reparten el tope dos veces.
  PERFORM pg_advisory_xact_lock(hashtextextended('conteo_caja_tomar', 0));
  IF (SELECT count(*) FROM public.conteo_caja_movimiento WHERE tomado_at > clock_timestamp() - interval '1 minute')
     >= (SELECT por_minuto FROM public.conteo_caja_config) THEN RETURN NULL; END IF;
  SELECT m.id INTO v_id FROM public.conteo_caja_movimiento m
  WHERE m.estado = 'PENDIENTE' AND m.id IN (SELECT q.movimiento_id FROM public.conteo_caja_se_puede() q)
  ORDER BY m.created_at, m.erp_product_id
  LIMIT 1 FOR UPDATE SKIP LOCKED;$n$),
    ('public.conteo_caja_tomar()', 'm.sentido', $a$'id', m.id, 'conteo_id', m.conteo_id,$a$, $n$'id', m.id, 'sentido', m.sentido, 'conteo_id', m.conteo_id,$n$),
    ('public.get_conteo_caja(uuid)', 'm.sentido', $a$'id', m.id, 'erp_product_id'$a$, $n$'id', m.id, 'sentido', m.sentido, 'erp_product_id'$n$)
  ) t(fn, marca, a, n) LOOP
    v := pg_get_functiondef(c.fn::regprocedure);
    CONTINUE WHEN position(c.marca IN v) > 0;
    IF (length(v) - length(replace(v, c.a, ''))) / length(c.a) <> 1 THEN RAISE EXCEPTION '% cambió (%)', c.fn, c.marca; END IF;
    EXECUTE replace(v, c.a, c.n);
  END LOOP;
END $mig$;

-- ¿Está cerrada, con seguridad? El día sale de `horario_de_sala` (especial,
-- feriado o semanal). Sin datos, o con datos que no cuadran, cuenta como abierta.
CREATE FUNCTION public.conteo_caja_sucursal_cerrada(p_branch bigint, p_ahora timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_f date := (p_ahora AT TIME ZONE 'America/El_Salvador')::date; v_t time := (p_ahora AT TIME ZONE 'America/El_Salvador')::time;
  h record; e record; v_feriado boolean;
BEGIN
  SELECT * INTO h FROM horario_de_sala(p_branch, v_f);
  IF FOUND THEN RETURN coalesce(h.cierra > h.abre AND (v_t < h.abre OR v_t >= h.cierra), false); END IF;
  -- Sin horas: sólo está cerrada si lo dice el día especial o el semanal.
  SELECT x.cerrada INTO e FROM sucursal_horario_especial x WHERE x.branch_id = p_branch AND x.fecha = v_f;
  IF FOUND THEN RETURN coalesce(e.cerrada, false); END IF;
  SELECT EXISTS (SELECT 1 FROM holidays f WHERE f.municipality IS NULL AND (f.holiday_date = v_f OR (f.is_recurring AND to_char(f.holiday_date, 'MMDD') = to_char(v_f, 'MMDD')))) INTO v_feriado;
  RETURN coalesce((SELECT b.weekly_hours -> (CASE WHEN v_feriado THEN 0 ELSE extract(dow FROM v_f)::int END)::text ->> 'isOpen' = 'false' FROM branches b WHERE b.id = p_branch), false);
EXCEPTION WHEN data_exception THEN RETURN false;
END $$;

CREATE FUNCTION public.conteo_caja_puerta(p_conteo_id uuid, p_accion text) RETURNS public.conteos_inventario
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario;
BEGIN
  SELECT * INTO v_c FROM conteos_inventario WHERE id = p_conteo_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  IF NOT coalesce(auth_has_module_permission('conteo_inventario', p_accion), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  IF auth_module_scope('conteo_inventario') IS DISTINCT FROM 'ALL' AND v_c.branch_id IS DISTINCT FROM auth_employee_branch_id() THEN RAISE EXCEPTION 'FUERA_DE_ALCANCE'; END IF;
  IF p_accion = 'can_approve' THEN
    IF auth_employee_id() IS NULL OR NOT coalesce(auth_no_bloqueado(), false) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
    IF NOT v_c.aplica_en_caja OR v_c.status <> 'CERRADO' THEN RAISE EXCEPTION 'CONTEO_NO_VA_A_LA_CAJA'; END IF;
    PERFORM 1 FROM conteos_inventario WHERE id = p_conteo_id FOR UPDATE;
  END IF;
  RETURN v_c;
END $$;

-- Alguna línea entró en la caja, o no se sabe si entró.
CREATE FUNCTION public.conteo_caja_movio_algo(p_lineas jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, extensions AS $$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lineas) x
                  WHERE (x->>'incierto')::boolean OR ((x->>'hecho')::boolean AND coalesce(nullif(x->>'movido', '')::numeric, 1) <> 0));
$$;

CREATE FUNCTION public.conteo_caja_totales(p_conteo_id uuid, p_estado text, OUT productos integer, OUT entran numeric, OUT salen numeric)
LANGUAGE sql STABLE SET search_path = public, extensions AS $$
  SELECT count(DISTINCT m.id)::int, coalesce(sum(u) FILTER (WHERE u > 0), 0), coalesce(-sum(u) FILTER (WHERE u < 0), 0)
    FROM conteo_caja_movimiento m LEFT JOIN LATERAL (SELECT (x->>'unidades')::numeric u FROM jsonb_array_elements(m.lineas) x) l ON true
   WHERE m.conteo_id = p_conteo_id AND m.sentido = 'AJUSTE' AND m.estado = p_estado;
$$;

-- Lo que se ve antes de decidir.
CREATE FUNCTION public.conteo_caja_resumen(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_caja_puerta(p_conteo_id, 'can_view'); t record;
BEGIN
  SELECT * INTO t FROM conteo_caja_totales(p_conteo_id, 'POR_AUTORIZAR');
  RETURN json_build_object('aplica_en_caja', v_c.aplica_en_caja, 'estado', v_c.caja_estado,
    'por_autorizar', json_build_object('productos', t.productos, 'entran', t.entran, 'salen', t.salen),
    'por_estado', (SELECT coalesce(json_object_agg(q.k, q.n), '{}'::json) FROM (SELECT m.sentido || ':' || m.estado k, count(*) n FROM conteo_caja_movimiento m WHERE m.conteo_id = p_conteo_id GROUP BY 1) q),
    'medidos_despues', (SELECT coalesce(json_agg(DISTINCT m.erp_product_id), '[]'::json) FROM conteo_caja_medidos_despues(p_conteo_id) q JOIN conteo_caja_movimiento m
                          ON m.conteo_id = p_conteo_id AND m.erp_product_id = q.producto_id AND m.is_vencidos = q.vencidos AND m.estado IN ('POR_AUTORIZAR', 'PENDIENTE', 'ERROR', 'INCIERTO')),
    'abierta_ahora', NOT conteo_caja_sucursal_cerrada(v_c.branch_id),
    'por_minuto', (SELECT g.por_minuto FROM conteo_caja_config g), 'maximo_abierta', (SELECT g.maximo_abierta FROM conteo_caja_config g),
    'historia', (SELECT coalesce(json_agg(json_build_object('tipo', a.tipo, 'productos', a.productos, 'entran', a.entran, 'salen', a.salen, 'motivo', a.motivo, 'at', a.created_at,
                        'por', json_build_object('id', e.id, 'nombre', e.nombre_corto, 'photo_url', e.photo_url)) ORDER BY a.id DESC), '[]'::json)
                   FROM conteo_caja_autorizaciones a JOIN employees e ON e.id = a.por WHERE a.conteo_id = p_conteo_id));
END $$;

-- Productos de este conteo que otro midió después: su diferencia ya cuenta lo
-- que éste movió o dejó de mover. Mover algo de éste la descuadra. No cuenta
-- el que se descartó entero o ya se revirtió.
CREATE FUNCTION public.conteo_caja_medidos_despues(p_conteo_id uuid) RETURNS TABLE (producto_id integer, vencidos boolean)
LANGUAGE sql STABLE SET search_path = public, extensions SET enable_nestloop = off AS $$
  WITH mio AS MATERIALIZED (
    SELECT i.erp_product_id pid, i.is_vencidos venc, max(coalesce(greatest(i.contado_at, i.recontado_at), c.finalizado_at)) cuando
      FROM conteo_inventario_items i JOIN conteos_inventario c ON c.id = i.conteo_id WHERE i.conteo_id = p_conteo_id AND i.fisico_cantidad IS NOT NULL GROUP BY 1, 2
  ), otro AS MATERIALIZED (
    SELECT o.id, i.erp_product_id pid, i.is_vencidos venc, max(coalesce(greatest(i.contado_at, i.recontado_at), o.finalizado_at, o.created_at)) cuando
      FROM conteos_inventario o JOIN conteo_inventario_items i ON i.conteo_id = o.id AND i.fisico_cantidad IS NOT NULL
     WHERE o.branch_id = (SELECT c.branch_id FROM conteos_inventario c WHERE c.id = p_conteo_id) AND o.id <> p_conteo_id AND o.aplica_en_caja GROUP BY 1, 2, 3
  ), anulado AS MATERIALIZED (
    SELECT m.conteo_id, m.erp_product_id pid, m.is_vencidos venc FROM conteo_caja_movimiento m
     WHERE (m.sentido = 'REVERSO' AND m.estado = 'HECHO')
        OR (m.sentido = 'AJUSTE' AND m.estado IN ('OMITIDO', 'DESCARTADO') AND NOT conteo_caja_movio_algo(m.lineas)))
  SELECT DISTINCT mio.pid, mio.venc FROM mio JOIN otro ON otro.pid = mio.pid AND otro.venc = mio.venc AND otro.cuando > mio.cuando
    LEFT JOIN anulado a ON a.conteo_id = otro.id AND a.pid = otro.pid AND a.venc = otro.venc WHERE a.conteo_id IS NULL;
$$;

-- Lo autorizado que se puede aplicar ahora: sucursal cerrada, o una prueba
-- chica autorizada con la sucursal abierta. Si mientras esperaba otro conteo
-- midió el producto, no sale: se descarta ése, o sigue si el otro se borra.
CREATE FUNCTION public.conteo_caja_se_puede() RETURNS TABLE (movimiento_id uuid, conteo_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions SET enable_nestloop = off AS $$
  WITH c AS MATERIALIZED (
    SELECT c.id, NOT conteo_caja_sucursal_cerrada(c.branch_id) abierta FROM conteos_inventario c
     WHERE c.id IN (SELECT q.conteo_id FROM conteo_caja_movimiento q WHERE q.estado = 'PENDIENTE')
  ), m AS MATERIALIZED (
    SELECT m.id, m.conteo_id, m.erp_product_id pid, m.is_vencidos venc FROM conteo_caja_movimiento m JOIN conteo_caja_autorizaciones a ON a.id = m.autorizacion_id JOIN c ON c.id = m.conteo_id
     WHERE m.estado = 'PENDIENTE' AND (a.aunque_abierta OR NOT c.abierta)
  ), nuevo AS MATERIALIZED (
    SELECT x.id, q.producto_id pid, q.vencidos venc FROM (SELECT DISTINCT m.conteo_id id FROM m) x CROSS JOIN LATERAL conteo_caja_medidos_despues(x.id) q)
  SELECT m.id, m.conteo_id FROM m LEFT JOIN nuevo n ON n.id = m.conteo_id AND n.pid = m.pid AND n.venc = m.venc WHERE n.id IS NULL;
$$;

-- Aplicar: se confirma lo que se vio. Si cambió, no se autoriza.
CREATE FUNCTION public.conteo_caja_autorizar(p_conteo_id uuid, p_productos integer, p_entran numeric, p_salen numeric, p_aunque_abierta boolean DEFAULT false) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_caja_puerta(p_conteo_id, 'can_approve'); t record; v_a bigint; v_n int;
BEGIN
  SELECT * INTO t FROM conteo_caja_totales(p_conteo_id, 'POR_AUTORIZAR');
  IF t.productos = 0 THEN RAISE EXCEPTION 'NADA_POR_APLICAR'; END IF;
  IF (t.productos, t.entran, t.salen) IS DISTINCT FROM (p_productos, p_entran, p_salen) THEN RAISE EXCEPTION 'TOTAL_CAMBIO'; END IF;
  IF p_aunque_abierta AND t.productos > (SELECT maximo_abierta FROM conteo_caja_config) THEN RAISE EXCEPTION 'DEMASIADOS_CON_LA_SUCURSAL_ABIERTA'; END IF;
  -- Un conteo más nuevo del mismo producto ya midió esta diferencia: aplicar los
  -- dos la mueve dos veces. Se descarta ese producto y se autoriza el resto.
  IF EXISTS (SELECT 1 FROM conteo_caja_medidos_despues(p_conteo_id) q JOIN conteo_caja_movimiento m ON m.conteo_id = p_conteo_id AND m.estado = 'POR_AUTORIZAR'
              AND m.erp_product_id = q.producto_id AND m.is_vencidos = q.vencidos) THEN RAISE EXCEPTION 'HAY_UN_CONTEO_MAS_NUEVO'; END IF;
  INSERT INTO conteo_caja_autorizaciones (conteo_id, tipo, productos, entran, salen, aunque_abierta, por)
  VALUES (p_conteo_id, 'APLICAR', t.productos, t.entran, t.salen, coalesce(p_aunque_abierta, false), auth_employee_id()) RETURNING id INTO v_a;
  UPDATE conteo_caja_movimiento SET estado = 'PENDIENTE', autorizacion_id = v_a, updated_at = now() WHERE conteo_id = p_conteo_id AND estado = 'POR_AUTORIZAR';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM conteo_caja_recalcular(p_conteo_id);
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'CONTEO_CAJA_AUTORIZADO', p_conteo_id::text, jsonb_build_object('productos', v_n, 'entran', t.entran, 'salen', t.salen), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'productos', v_n, 'empieza_ya', EXISTS (SELECT 1 FROM conteo_caja_se_puede() q WHERE q.conteo_id = p_conteo_id));
END $$;

-- No aplicarlo (o parar lo que falta): lo ya hecho no se toca y se puede
-- revertir. Con `p_productos`, también cierra los que quedaron con error o por
-- revisar y se resolvieron a mano.
CREATE FUNCTION public.conteo_caja_descartar(p_conteo_id uuid, p_motivo text, p_productos integer[] DEFAULT NULL) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_caja_puerta(p_conteo_id, 'can_approve'); v_a bigint; v_n int; v_e numeric; v_s numeric;
BEGIN
  IF length(btrim(coalesce(p_motivo, ''))) < 5 THEN RAISE EXCEPTION 'MOTIVO_MUY_CORTO'; END IF;
  WITH u AS (UPDATE conteo_caja_movimiento m SET estado = 'DESCARTADO', updated_at = now(),
                    -- De uno por revisar no se sabe qué entró: queda anotado para el reverso.
                    lineas = CASE WHEN m.estado <> 'INCIERTO' THEN m.lineas ELSE
                      (SELECT jsonb_agg(CASE WHEN (x->>'hecho')::boolean THEN x ELSE x || '{"incierto": true}' END ORDER BY k) FROM jsonb_array_elements(m.lineas) WITH ORDINALITY t(x, k)) END
              WHERE m.conteo_id = p_conteo_id AND CASE WHEN p_productos IS NULL THEN m.estado IN ('POR_AUTORIZAR', 'PENDIENTE')
                      ELSE m.erp_product_id = ANY (p_productos) AND m.estado IN ('POR_AUTORIZAR', 'PENDIENTE', 'ERROR', 'INCIERTO') END RETURNING m.id, m.lineas)
  SELECT count(DISTINCT u.id), coalesce(sum(q.n) FILTER (WHERE q.n > 0), 0), coalesce(-sum(q.n) FILTER (WHERE q.n < 0), 0) INTO v_n, v_e, v_s
    FROM u LEFT JOIN LATERAL (SELECT (x->>'unidades')::numeric n FROM jsonb_array_elements(u.lineas) x WHERE (x->>'hecho')::boolean IS NOT TRUE) q ON true;
  IF v_n = 0 THEN RAISE EXCEPTION 'NADA_POR_APLICAR'; END IF;
  INSERT INTO conteo_caja_autorizaciones (conteo_id, tipo, productos, entran, salen, motivo, por)
  VALUES (p_conteo_id, 'DESCARTAR', v_n, v_e, v_s, btrim(p_motivo), auth_employee_id()) RETURNING id INTO v_a;
  PERFORM conteo_caja_recalcular(p_conteo_id);
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'CONTEO_CAJA_DESCARTADO', p_conteo_id::text, jsonb_build_object('productos', v_n, 'motivo', btrim(p_motivo)), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'productos', v_n);
END $$;

-- Lo contrario de lo que de verdad se movió (`movido` de cada línea), con la
-- existencia que se ve hoy. La que manda es la de la caja, que se vuelve a
-- leer al aplicar.
CREATE FUNCTION public.conteo_caja_plan_reverso(p_conteo_id uuid) RETURNS TABLE (producto_id integer, vencidos boolean, lineas jsonb, puede boolean, porque text)
LANGUAGE sql STABLE SET search_path = public, extensions SET enable_nestloop = off AS $$
  WITH m AS MATERIALIZED (
    SELECT m.*, em.erp_sucursal_id suc, coalesce(p.regulado, false) reg FROM conteo_caja_movimiento m JOIN conteos_inventario c ON c.id = m.conteo_id
      LEFT JOIN products p ON p.id = m.erp_product_id
      LEFT JOIN LATERAL (SELECT e.erp_sucursal_id FROM erp_sucursal_map e WHERE e.branch_id = c.branch_id LIMIT 1) em ON true
     WHERE m.conteo_id = p_conteo_id AND m.sentido = 'AJUSTE' AND m.estado IN ('HECHO', 'ERROR', 'INCIERTO', 'DESCARTADO')
       AND NOT EXISTS (SELECT 1 FROM conteo_caja_movimiento r WHERE r.conteo_id = m.conteo_id AND r.erp_product_id = m.erp_product_id AND r.is_vencidos = m.is_vencidos AND r.sentido = 'REVERSO')
  ), l AS (
    SELECT m.id, m.erp_product_id pid, m.is_vencidos venc, m.suc, m.reg, x, nullif(x->>'movido', '')::numeric mov FROM m CROSS JOIN LATERAL jsonb_array_elements(m.lineas) x
  ), inv AS (
    SELECT i.erp_product_id pid, i.is_vencidos venc, CASE WHEN q.reg THEN lote_normal(i.lote) ELSE '' END lote,
           sum(i.cantidad * substring(conteo_grupo_key(i.erp_product_id, i.presentacion) FROM '^F(\d+)$')::int) n
      FROM (SELECT DISTINCT m.erp_product_id, m.is_vencidos, m.suc, m.reg FROM m) q
      JOIN inventory i ON i.erp_product_id = q.erp_product_id AND i.erp_sucursal_id = q.suc AND i.is_vencidos = q.is_vencidos GROUP BY 1, 2, 3
  ), falta AS (
    SELECT s.id, string_agg(CASE WHEN s.lote = '' THEN '' ELSE 'Lote ' || s.lote || ': ' END || 'hay ' || coalesce(inv.n, 0)::int || ' y hay que sacar ' || s.n::int, '. ') t
      FROM (SELECT l.id, l.pid, l.venc, CASE WHEN l.reg THEN lote_normal(l.x->>'lote') ELSE '' END lote, sum(l.mov) n FROM l GROUP BY 1, 2, 3, 4 HAVING sum(l.mov) > 0) s
      LEFT JOIN inv ON inv.pid = s.pid AND inv.venc = s.venc AND inv.lote IS NOT DISTINCT FROM s.lote
     WHERE coalesce(inv.n, 0) < s.n GROUP BY 1
  ), nuevo AS MATERIALIZED (SELECT q.producto_id pid, q.vencidos venc FROM conteo_caja_medidos_despues(p_conteo_id) q
  ), g AS (
    SELECT l.id, bool_or((l.x->>'incierto')::boolean) OR bool_or((l.x->>'hecho')::boolean AND l.mov IS NULL) duda,
           jsonb_agg(jsonb_build_object('lote', l.x->>'lote', 'vence', l.x->>'vence', 'unidades', -l.mov, 'factor_desconocido', false, 'fecha_confirmada', true)) FILTER (WHERE l.mov <> 0) ls
      FROM l GROUP BY 1)
  SELECT m.erp_product_id, m.is_vencidos, g.ls, NOT (coalesce(g.duda, false) OR m.estado = 'INCIERTO') AND nuevo.pid IS NULL AND f.t IS NULL,
         CASE WHEN g.duda OR m.estado = 'INCIERTO' THEN 'No se sabe con exactitud cuánto se movió. Se revisa a mano.'
              WHEN nuevo.pid IS NOT NULL THEN 'Otro conteo más nuevo ya midió este producto. Revertir este lo descuadra.' ELSE f.t END
    FROM m JOIN g ON g.id = m.id LEFT JOIN falta f ON f.id = m.id
    LEFT JOIN nuevo ON nuevo.pid = m.erp_product_id AND nuevo.venc = m.is_vencidos WHERE g.ls IS NOT NULL OR g.duda OR m.estado = 'INCIERTO';
$$;

-- `p_productos` null = el conteo completo. Con `p_solo_ver` no escribe nada.
CREATE FUNCTION public.conteo_caja_revertir(p_conteo_id uuid, p_motivo text DEFAULT NULL, p_productos integer[] DEFAULT NULL, p_solo_ver boolean DEFAULT true, p_aunque_abierta boolean DEFAULT false) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_c conteos_inventario := conteo_caja_puerta(p_conteo_id, 'can_approve'); v_a bigint; v_lista json; v_n int; v_e numeric; v_s numeric;
BEGIN
  IF EXISTS (SELECT 1 FROM conteo_caja_movimiento WHERE conteo_id = p_conteo_id AND estado IN ('PENDIENTE', 'APLICANDO')) THEN RAISE EXCEPTION 'SE_ESTA_APLICANDO'; END IF;
  CREATE TEMP TABLE IF NOT EXISTS _reverso (producto_id int, vencidos boolean, lineas jsonb, puede boolean, porque text) ON COMMIT DROP;
  TRUNCATE _reverso;
  INSERT INTO _reverso SELECT q.* FROM conteo_caja_plan_reverso(p_conteo_id) q WHERE p_productos IS NULL OR q.producto_id = ANY (p_productos);
  SELECT count(DISTINCT (r.producto_id, r.vencidos)), coalesce(sum(u.n) FILTER (WHERE u.n > 0), 0), coalesce(-sum(u.n) FILTER (WHERE u.n < 0), 0) INTO v_n, v_e, v_s
    FROM _reverso r LEFT JOIN LATERAL (SELECT (x->>'unidades')::numeric n FROM jsonb_array_elements(r.lineas) x) u ON true WHERE r.puede;
  SELECT coalesce(json_agg(json_build_object('producto_id', r.producto_id, 'producto', p.nombre, 'vencidos', r.vencidos, 'puede', r.puede, 'porque', r.porque, 'lineas', r.lineas) ORDER BY r.puede, p.nombre), '[]'::json)
    INTO v_lista FROM _reverso r LEFT JOIN products p ON p.id = r.producto_id;
  IF p_solo_ver THEN RETURN json_build_object('productos', v_n, 'entran', v_e, 'salen', v_s, 'lista', v_lista); END IF;

  IF length(btrim(coalesce(p_motivo, ''))) < 5 THEN RAISE EXCEPTION 'MOTIVO_MUY_CORTO'; END IF;
  IF v_n = 0 THEN RAISE EXCEPTION 'NADA_POR_REVERTIR'; END IF;
  IF p_aunque_abierta AND v_n > (SELECT maximo_abierta FROM conteo_caja_config) THEN RAISE EXCEPTION 'DEMASIADOS_CON_LA_SUCURSAL_ABIERTA'; END IF;
  INSERT INTO conteo_caja_autorizaciones (conteo_id, tipo, productos, entran, salen, motivo, aunque_abierta, por)
  VALUES (p_conteo_id, 'REVERTIR', v_n, v_e, v_s, btrim(p_motivo), coalesce(p_aunque_abierta, false), auth_employee_id()) RETURNING id INTO v_a;
  INSERT INTO conteo_caja_movimiento (conteo_id, erp_product_id, is_vencidos, lineas, estado, sentido, autorizacion_id)
  SELECT p_conteo_id, r.producto_id, r.vencidos, r.lineas, 'PENDIENTE', 'REVERSO', v_a FROM _reverso r WHERE r.puede;
  -- El conteo se dio por malo: los precios que fijó vuelven a estar por confirmar.
  UPDATE lote_precios p SET confirmado = false, updated_at = now()
    FROM lote_precio_conteos k JOIN lotes l ON l.id = k.lote_id JOIN _reverso r ON r.producto_id = l.product_id AND r.vencidos = k.vencidos AND r.puede
   WHERE k.origen_id = p_conteo_id AND p.lote_id = k.lote_id AND p.erp_sucursal_id = k.erp_sucursal_id AND p.vencidos = k.vencidos AND p.origen = 'conteo' AND p.confirmado;
  PERFORM conteo_caja_recalcular(p_conteo_id);
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'CONTEO_CAJA_REVERTIDO', p_conteo_id::text, jsonb_build_object('productos', v_n, 'motivo', btrim(p_motivo)), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'productos', v_n, 'entran', v_e, 'salen', v_s, 'lista', v_lista);
END $$;

-- Reintentar es mandar otra vez a la caja: autorización nueva, a nombre de
-- quien lo pide, y con la sucursal cerrada. Uno por revisar exige decir que se
-- miraron los movimientos del producto y lo que falta no entró.
DROP FUNCTION public.conteo_caja_reintentar(uuid);
CREATE FUNCTION public.conteo_caja_reintentar(p_movimiento_id uuid, p_revisado boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v_conteo uuid; m conteo_caja_movimiento; v_c conteos_inventario; v_e numeric; v_s numeric; v_a bigint;
BEGIN
  SELECT x.conteo_id INTO v_conteo FROM conteo_caja_movimiento x WHERE x.id = p_movimiento_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_SE_PUEDE_REINTENTAR'; END IF;
  v_c := conteo_caja_puerta(v_conteo, 'can_approve');
  SELECT * INTO m FROM conteo_caja_movimiento x WHERE x.id = p_movimiento_id AND x.estado IN ('ERROR', 'INCIERTO') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_SE_PUEDE_REINTENTAR'; END IF;
  IF m.estado = 'INCIERTO' AND p_revisado IS NOT TRUE THEN RAISE EXCEPTION 'REVISA_ANTES_DE_REINTENTAR'; END IF;
  IF m.sentido = 'AJUSTE' AND EXISTS (SELECT 1 FROM conteo_caja_movimiento r WHERE r.conteo_id = v_conteo AND r.erp_product_id = m.erp_product_id
       AND r.is_vencidos = m.is_vencidos AND r.sentido = 'REVERSO') THEN RAISE EXCEPTION 'YA_SE_REVIRTIO'; END IF;
  IF EXISTS (SELECT 1 FROM conteo_caja_medidos_despues(v_conteo) q WHERE q.producto_id = m.erp_product_id AND q.vencidos = m.is_vencidos) THEN RAISE EXCEPTION 'HAY_UN_CONTEO_MAS_NUEVO'; END IF;
  SELECT coalesce(sum(u) FILTER (WHERE u > 0), 0), coalesce(-sum(u) FILTER (WHERE u < 0), 0) INTO v_e, v_s
    FROM (SELECT (x->>'unidades')::numeric u FROM jsonb_array_elements(m.lineas) x WHERE (x->>'hecho')::boolean IS NOT TRUE) q;
  INSERT INTO conteo_caja_autorizaciones (conteo_id, tipo, productos, entran, salen, motivo, por)
  VALUES (v_conteo, CASE m.sentido WHEN 'REVERSO' THEN 'REVERTIR' ELSE 'APLICAR' END, 1, v_e, v_s,
          CASE WHEN m.estado = 'INCIERTO' THEN 'Reintento: se revisó en la caja' ELSE 'Reintento' END, auth_employee_id()) RETURNING id INTO v_a;
  UPDATE conteo_caja_movimiento SET estado = 'PENDIENTE', autorizacion_id = v_a, error = NULL, updated_at = now(),
         lineas = (SELECT jsonb_agg(x - 'incierto' ORDER BY k) FROM jsonb_array_elements(m.lineas) WITH ORDINALITY t(x, k)) WHERE id = m.id;
  PERFORM conteo_caja_recalcular(v_conteo);
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'CONTEO_CAJA_REINTENTADO', v_conteo::text, jsonb_build_object('producto', m.erp_product_id, 'sentido', m.sentido, 'estaba', m.estado), 'ADMIN_PANEL');
  RETURN jsonb_build_object('ok', true, 'empieza_ya', EXISTS (SELECT 1 FROM conteo_caja_se_puede() q WHERE q.movimiento_id = m.id));
END $$;

REVOKE EXECUTE ON FUNCTION public.conteo_caja_sucursal_cerrada(bigint, timestamptz), public.conteo_caja_se_puede(), public.conteo_caja_puerta(uuid, text), public.conteo_caja_totales(uuid, text), public.conteo_caja_plan_reverso(uuid), public.conteo_caja_medidos_despues(uuid), public.conteo_caja_movio_algo(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_caja_se_puede() TO service_role;
REVOKE EXECUTE ON FUNCTION public.conteo_caja_resumen(uuid), public.conteo_caja_autorizar(uuid, integer, numeric, numeric, boolean), public.conteo_caja_descartar(uuid, text, integer[]), public.conteo_caja_reintentar(uuid, boolean), public.conteo_caja_revertir(uuid, text, integer[], boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteo_caja_resumen(uuid), public.conteo_caja_autorizar(uuid, integer, numeric, numeric, boolean), public.conteo_caja_descartar(uuid, text, integer[]), public.conteo_caja_reintentar(uuid, boolean), public.conteo_caja_revertir(uuid, text, integer[], boolean, boolean) TO authenticated, service_role;

-- La fila sigue inactiva a propósito: la despacha tick-minuto leyendo este
-- comando. Con la sucursal abierta no llama a nadie.
DO $$
DECLARE j record;
BEGIN
  SELECT jobid, command INTO j FROM cron.job WHERE jobname = 'conteo-caja-cada-minuto';
  IF NOT FOUND THEN RAISE NOTICE 'sin conteo-caja-cada-minuto'; RETURN; END IF;
  IF position('conteo_caja_se_puede' IN j.command) > 0 THEN RETURN; END IF;
  IF position('SELECT 1 FROM public.conteo_caja_movimiento WHERE estado = ''PENDIENTE''' IN j.command) = 0 THEN RAISE EXCEPTION 'conteo-caja-cada-minuto cambió'; END IF;
  PERFORM cron.alter_job(j.jobid, command => replace(j.command, 'SELECT 1 FROM public.conteo_caja_movimiento WHERE estado = ''PENDIENTE''', 'SELECT 1 FROM public.conteo_caja_se_puede()'));
END $$;
NOTIFY pgrst, 'reload schema';

-- falla-en-pruebas: sin el cron sale sin tocar nada; sólo lanza si el cron existe con otro comando, y en la historia siempre es el de la migración que lo creó.
-- jsonb-agg: `conteo_caja_reintentar` rehace las líneas de un solo producto (un puñado); lo que devuelve es un objeto de dos campos.
