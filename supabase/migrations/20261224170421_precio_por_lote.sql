-- Un lote puede traer varios precios impresos, cada uno con su cantidad
-- (usuario, 2026-12-22: «si, bueno, multiples precios»). No cambia precios de
-- venta ni existencias, y no manda nada a la caja.
--
-- «Sin confirmar» no se guarda: es la existencia del lote menos lo que suman
-- sus precios. Se mueve con lo que ya se anota por lote en `inv_movimientos`,
-- en la misma corrida: no hay cron nuevo y sin movimiento no se escribe.
SET lock_timeout = '5s';

CREATE TABLE public.lote_precios (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lote_id         bigint NOT NULL REFERENCES public.lotes(id) ON DELETE CASCADE,
  erp_sucursal_id smallint NOT NULL,
  vencidos        boolean NOT NULL DEFAULT false,
  vineta          numeric(12,2) NOT NULL CHECK (vineta > 0),
  vineta_unidades numeric(12,3) NOT NULL DEFAULT 1 CHECK (vineta_unidades > 0),
  unidades        numeric(14,3) NOT NULL DEFAULT 0 CHECK (unidades >= 0),
  confirmado      boolean NOT NULL DEFAULT false,
  origen          text NOT NULL CHECK (origen IN ('compra', 'conteo', 'lista', 'traslado')),
  por             uuid,
  at              timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades)
);
COMMENT ON TABLE public.lote_precios IS
  'Los precios impresos de cada lote en cada sucursal, con las unidades que quedan de cada uno. La existencia del lote manda: lo que no cubren estas filas está sin confirmar.';

-- Hasta qué hora ya está contado cada lote: lo de antes no se vuelve a restar.
CREATE TABLE public.lote_precio_conteos (
  lote_id         bigint NOT NULL REFERENCES public.lotes(id) ON DELETE CASCADE,
  erp_sucursal_id smallint NOT NULL,
  vencidos        boolean NOT NULL DEFAULT false,
  contado_at      timestamptz NOT NULL,
  origen          text NOT NULL,
  origen_id       uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lote_id, erp_sucursal_id, vencidos)
);

-- Qué precio movió cada movimiento. Append-only: con él la entrada de un
-- traslado sabe con qué precio salió, y una anulación devuelve al mismo.
CREATE TABLE public.lote_precio_movimientos (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mov_id          bigint NOT NULL REFERENCES public.inv_movimientos(id) ON DELETE CASCADE,
  lote_precio_id  bigint NOT NULL REFERENCES public.lote_precios(id) ON DELETE CASCADE,
  unidades        numeric(14,3) NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lote_precio_movimientos_mov_idx ON public.lote_precio_movimientos (mov_id);
CREATE INDEX lote_precio_movimientos_precio_idx ON public.lote_precio_movimientos (lote_precio_id);

CREATE TABLE public.lote_precio_estado (
  id            boolean PRIMARY KEY DEFAULT true CHECK (id),
  ultimo_mov_id bigint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- El movimiento que no se pudo llevar a su precio: se salta y queda aquí.
CREATE TABLE public.lote_precio_fallas (
  mov_id     bigint PRIMARY KEY REFERENCES public.inv_movimientos(id) ON DELETE CASCADE,
  error      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.lote_precio_estado (ultimo_mov_id) SELECT coalesce(max(id), 0) FROM public.inv_movimientos;

DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['lote_precios', 'lote_precio_conteos', 'lote_precio_movimientos', 'lote_precio_fallas', 'lote_precio_estado'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT public.auth_has_module_permission(''inventario'', ''can_view'')))', t || '_select', t);
    EXECUTE format('CREATE POLICY bloqueo_global ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.auth_no_bloqueado())) WITH CHECK ((SELECT public.auth_no_bloqueado()))', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM authenticated', t);
  END LOOP;
END $rls$;

-- La hora real de un movimiento. La venta llega minutos después de hacerse: se
-- toma la de la factura, no la de cuando se anotó.
CREATE FUNCTION public.lote_precio_hora(p_ref_tabla text, p_ref_id text, p_tipo text, p_ocurrido timestamptz)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE WHEN p_ref_tabla = 'venta' AND p_tipo = 'venta' THEN coalesce(
           (SELECT (s.fecha + s.hora) AT TIME ZONE 'America/El_Salvador' FROM public.sales_invoices s
             WHERE s.id = p_ref_id::bigint AND s.fecha IS NOT NULL AND s.hora IS NOT NULL), p_ocurrido)
         ELSE p_ocurrido END
$function$;

-- Lleva cada movimiento a su precio. Donde no se sabe, no toca nada: esas
-- unidades quedan sin confirmar.
CREATE FUNCTION public.lote_precios_aplicar(p_movs bigint[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  m record; f record; v_precio numeric; v_un numeric; v_conf boolean; v_origen text; v_id bigint; v_por uuid;
  v_toma numeric; v_resta numeric; v_n int := 0; v_hubo boolean;
BEGIN
  FOR m IN
    SELECT i.* FROM public.inv_movimientos i
      JOIN public.lotes l ON l.id = i.lote_id AND l.lote <> 'INICIAL' AND l.origen <> 'interno'
     WHERE i.id = ANY (p_movs) AND i.unidades <> 0
       -- El saldo inicial y los conteos no mueven precios: el conteo los fija enteros.
       AND i.ref_tabla NOT IN ('inicial', 'conteo')
       AND NOT EXISTS (SELECT 1 FROM public.lote_precio_movimientos x WHERE x.mov_id = i.id)
       AND NOT EXISTS (SELECT 1 FROM public.lote_precio_conteos c
                        WHERE c.lote_id = i.lote_id AND c.erp_sucursal_id = i.erp_sucursal_id AND c.vencidos = i.vencidos
                          AND public.lote_precio_hora(i.ref_tabla, i.ref_id, i.tipo, i.ocurrido_at) <= c.contado_at)
     -- En un traslado la salida va primero: la entrada usa su precio.
     ORDER BY i.id
  LOOP
    v_id := NULL; v_precio := NULL; v_un := NULL; v_hubo := false;

    -- 1. Lo contrario de algo ya anotado (una anulación, una corrección, la
    --    entrada de un traslado, el paso a vencidos): con sus mismos precios.
    v_resta := abs(m.unidades);
    FOR f IN
      SELECT p.vineta, p.vineta_unidades, p.confirmado, p.origen, p.por, sum(-x.unidades * sign(m.unidades)) AS u
        FROM public.inv_movimientos o
        JOIN public.lote_precio_movimientos x ON x.mov_id = o.id
        JOIN public.lote_precios p ON p.id = x.lote_precio_id
       WHERE o.ref_tabla = m.ref_tabla AND o.ref_id = m.ref_id AND o.renglon = m.renglon AND o.lote_id = m.lote_id AND o.id <> m.id
       GROUP BY 1, 2, 3, 4, 5 HAVING sum(-x.unidades * sign(m.unidades)) > 0
       ORDER BY 1, 2
    LOOP
      EXIT WHEN v_resta <= 0;
      v_hubo := true;
      v_toma := least(v_resta, f.u);
      INSERT INTO public.lote_precios AS p (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades, unidades, confirmado, origen, por)
      VALUES (m.lote_id, m.erp_sucursal_id, m.vencidos, f.vineta, f.vineta_unidades, greatest(sign(m.unidades) * v_toma, 0), f.confirmado,
              CASE WHEN m.ref_tabla = 'traslado' THEN 'traslado' ELSE f.origen END, f.por)
      ON CONFLICT (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades)
        DO UPDATE SET unidades = greatest(p.unidades + sign(m.unidades) * v_toma, 0), updated_at = now(),
                      confirmado = p.confirmado AND (EXCLUDED.confirmado OR EXCLUDED.unidades = 0)
      RETURNING p.id INTO v_id;
      INSERT INTO public.lote_precio_movimientos (mov_id, lote_precio_id, unidades) VALUES (m.id, v_id, sign(m.unidades) * v_toma);
      v_resta := v_resta - v_toma; v_n := v_n + 1;
    END LOOP;
    CONTINUE WHEN v_hubo;

    -- 2. La compra dice su precio.
    IF m.ref_tabla IN ('compra', 'compra_erroneo') AND m.unidades > 0 AND m.ref_id ~ '^\d+$' THEN
      SELECT coalesce(nullif(c.lotes->(m.renglon::int - 1)->>'vineta', '')::numeric, c.vineta), coalesce(c.unidades_por_presentacion, 1), c.cargado_por
        INTO v_precio, v_un, v_por FROM public.compra_registro c WHERE c.id = m.ref_id::bigint;
      CONTINUE WHEN coalesce(v_precio, 0) <= 0 OR coalesce(v_un, 0) <= 0;
      INSERT INTO public.lote_precios AS p (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades, unidades, confirmado, origen, por)
      VALUES (m.lote_id, m.erp_sucursal_id, m.vencidos, v_precio, v_un, m.unidades, true, 'compra', v_por)
      ON CONFLICT (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades)
        DO UPDATE SET unidades = p.unidades + EXCLUDED.unidades, updated_at = now()
      RETURNING p.id INTO v_id;
      INSERT INTO public.lote_precio_movimientos (mov_id, lote_precio_id, unidades) VALUES (m.id, v_id, m.unidades);
      v_n := v_n + 1;
      CONTINUE;
    END IF;

    CONTINUE WHEN m.unidades > 0;

    -- 3. La venta dice su presentación, y ésta su precio.
    IF m.ref_tabla = 'venta' THEN
      SELECT pp.vineta / coalesce(nullif(pp.factor, 0), 1), coalesce(nullif(pp.factor, 0), 1) INTO v_precio, v_un
        FROM public.sales_invoice_items it
        JOIN public.product_precios pp ON pp.product_id = it.erp_product_id AND pp.id_presentacion = it.id_presentacion
       WHERE it.invoice_id = m.ref_id::bigint AND coalesce(it.linea_num::bigint, it.id) = m.renglon AND it.erp_product_id = m.product_id AND pp.vineta > 0
       LIMIT 1;
      IF v_precio IS NOT NULL THEN
        SELECT CASE WHEN count(*) = 1 THEN min(p.id) END INTO v_id FROM public.lote_precios p
         WHERE p.lote_id = m.lote_id AND p.erp_sucursal_id = m.erp_sucursal_id AND p.vencidos = m.vencidos AND p.unidades > 0
           AND abs(p.vineta / p.vineta_unidades * v_un - v_precio * v_un) < 0.005 * greatest(1, v_un / p.vineta_unidades);
      END IF;
    END IF;

    -- 4. El lote entero tiene un solo precio, y confirmado: no hay otro posible.
    IF v_id IS NULL THEN
      SELECT CASE WHEN count(*) = 1 AND bool_and(p.confirmado)
                   AND sum(p.unidades) >= coalesce((SELECT e.existencia FROM public.lote_existencias e
                         WHERE e.lote_id = m.lote_id AND e.erp_sucursal_id = m.erp_sucursal_id AND e.vencidos = m.vencidos), 0)
                  THEN min(p.id) END INTO v_id
        FROM public.lote_precios p
       WHERE p.lote_id = m.lote_id AND p.erp_sucursal_id = m.erp_sucursal_id AND p.vencidos = m.vencidos AND p.unidades > 0;
    END IF;
    CONTINUE WHEN v_id IS NULL;

    SELECT least(p.unidades, -m.unidades) INTO v_toma FROM public.lote_precios p WHERE p.id = v_id FOR UPDATE;
    UPDATE public.lote_precios SET unidades = unidades - v_toma, updated_at = now() WHERE id = v_id;
    INSERT INTO public.lote_precio_movimientos (mov_id, lote_precio_id, unidades) VALUES (m.id, v_id, -v_toma);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $function$;

-- Se cuelga de la corrida que ya existe. Si algo falla, el inventario sigue y
-- la próxima corrida retoma desde donde quedó.
CREATE FUNCTION public.lote_precios_al_mover()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_desde bigint; v_ids bigint[]; v_uno bigint; v_hasta bigint; v_error text; v_fallas int := 0;
BEGIN
  BEGIN
    SELECT ultimo_mov_id INTO v_desde FROM public.lote_precio_estado WHERE id FOR UPDATE;
    SELECT array_agg(i.id ORDER BY i.id) INTO v_ids FROM public.inv_movimientos i WHERE i.id > v_desde;
    IF v_ids IS NULL THEN RETURN NULL; END IF;
    v_hasta := v_ids[cardinality(v_ids)];
    BEGIN
      PERFORM public.lote_precios_aplicar(v_ids);
    EXCEPTION WHEN OTHERS THEN
      -- Alguno no se pudo: de a uno, para que el malo no detenga a los demás.
      v_hasta := v_desde;
      FOREACH v_uno IN ARRAY v_ids LOOP
        BEGIN
          PERFORM public.lote_precios_aplicar(ARRAY[v_uno]);
        EXCEPTION
          -- Un choque del momento no es un movimiento malo: se reintenta en la próxima.
          WHEN deadlock_detected OR serialization_failure OR lock_not_available THEN EXIT;
          WHEN OTHERS THEN
            v_error := SQLERRM; v_fallas := v_fallas + 1;
            INSERT INTO public.lote_precio_fallas (mov_id, error) VALUES (v_uno, left(v_error, 500)) ON CONFLICT (mov_id) DO NOTHING;
            -- Lo que quedaba de cada precio ya no es seguro: se vuelve a confirmar.
            UPDATE public.lote_precios p SET confirmado = false, updated_at = now() FROM public.inv_movimientos i
             WHERE i.id = v_uno AND p.lote_id = i.lote_id AND p.erp_sucursal_id = i.erp_sucursal_id AND p.vencidos = i.vencidos;
        END;
        v_hasta := v_uno;
      END LOOP;
    END;
    UPDATE public.lote_precio_estado SET ultimo_mov_id = v_hasta WHERE id;
    IF v_fallas > 0 THEN
      PERFORM public.registrar_error_servidor('lote_precios_al_mover', 'Precios por lote',
        'Un movimiento no pasó a los precios por lote: ' || v_error, jsonb_build_object('movimientos', v_fallas, 'ver', 'lote_precio_fallas'));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.registrar_error_servidor('lote_precios_al_mover', 'Precios por lote', 'Los precios por lote no avanzaron: ' || SQLERRM);
  END;
  RETURN NULL;
END $function$;
CREATE TRIGGER lote_precios_al_mover AFTER INSERT ON public.inv_movimientos
  FOR EACH STATEMENT EXECUTE FUNCTION public.lote_precios_al_mover();

-- Lo contado, por precio. `unidades` en la unidad mínima; `contado_at`, la
-- hora de la última anotación del lote. Repetirla no cambia nada.
-- Un lote que viene se fija entero; uno que no viene no se toca.
CREATE FUNCTION public.lote_precios_fijar_por_conteo(p_origen text, p_origen_id uuid, p_sucursal bigint, p_filas jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_erp smallint; v_por uuid; v_lotes int := 0; v_nuevos int; v_ids bigint[];
BEGIN
  SELECT m.erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map m WHERE m.branch_id = p_sucursal ORDER BY m.es_bodega LIMIT 1;
  IF v_erp IS NULL THEN RAISE EXCEPTION 'Esa sucursal no existe.'; END IF;
  IF p_origen IS NULL OR p_origen_id IS NULL OR jsonb_typeof(p_filas) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Faltan datos del conteo.'; END IF;
  -- Una sola mano a la vez con el movimiento de inventario.
  PERFORM 1 FROM public.lote_precio_estado WHERE id FOR UPDATE;

  CREATE TEMP TABLE IF NOT EXISTS _lpc (product_id int, lote text, vence date, vencidos boolean, precio numeric, pu numeric, unidades numeric,
                                        contado_at timestamptz, por uuid, lote_id bigint) ON COMMIT DROP;
  TRUNCATE _lpc;
  INSERT INTO _lpc (product_id, lote, vence, vencidos, precio, pu, unidades, contado_at, por)
  SELECT (x->>'producto')::int, public.lote_normal(x->>'lote'), nullif(x->>'vence', '')::date, coalesce((x->>'vencidos')::boolean, false),
         round(nullif(x->>'precio', '')::numeric, 2), coalesce(nullif(x->>'precio_unidades', '')::numeric, 1), coalesce(nullif(x->>'unidades', '')::numeric, 0),
         (x->>'contado_at')::timestamptz, nullif(x->>'por', '')::uuid
    FROM jsonb_array_elements(p_filas) x;
  IF EXISTS (SELECT 1 FROM _lpc WHERE product_id IS NULL OR contado_at IS NULL OR unidades < 0 OR precio <= 0 OR pu <= 0) THEN
    RAISE EXCEPTION 'Hay renglones del conteo sin producto, sin hora o con números inválidos.';
  END IF;
  -- Sin número de lote no hay a qué ponerle precio.
  DELETE FROM _lpc WHERE lote = 'INICIAL';

  INSERT INTO public.lotes (product_id, lote, origen, vence)
  SELECT DISTINCT ON (c.product_id, c.lote) c.product_id, c.lote, 'laboratorio', c.vence FROM _lpc c
   WHERE NOT EXISTS (SELECT 1 FROM public.lotes l WHERE l.product_id = c.product_id AND l.lote = c.lote)
   ORDER BY c.product_id, c.lote, c.vence NULLS LAST
  ON CONFLICT (product_id, lote) DO NOTHING;
  GET DIAGNOSTICS v_nuevos = ROW_COUNT;
  UPDATE _lpc c SET lote_id = l.id FROM public.lotes l WHERE l.product_id = c.product_id AND l.lote = c.lote;

  -- Lo ya fijado por este mismo conteo, o por otro más reciente, no se repite.
  DELETE FROM _lpc c USING public.lote_precio_conteos k
   WHERE k.lote_id = c.lote_id AND k.erp_sucursal_id = v_erp AND k.vencidos = c.vencidos
     AND ((k.origen = p_origen AND k.origen_id = p_origen_id) OR k.contado_at > c.contado_at);

  INSERT INTO public.lote_precio_conteos (lote_id, erp_sucursal_id, vencidos, contado_at, origen, origen_id)
  SELECT lote_id, v_erp, vencidos, max(contado_at), p_origen, p_origen_id FROM _lpc GROUP BY 1, 3
  ON CONFLICT (lote_id, erp_sucursal_id, vencidos)
    DO UPDATE SET contado_at = EXCLUDED.contado_at, origen = EXCLUDED.origen, origen_id = EXCLUDED.origen_id, created_at = now();
  GET DIAGNOSTICS v_lotes = ROW_COUNT;

  UPDATE public.lote_precios p SET unidades = 0, updated_at = now()
   WHERE p.erp_sucursal_id = v_erp AND p.unidades <> 0
     AND EXISTS (SELECT 1 FROM _lpc c WHERE c.lote_id = p.lote_id AND c.vencidos = p.vencidos);
  INSERT INTO public.lote_precios (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades, unidades, confirmado, origen, por, at)
  SELECT lote_id, v_erp, vencidos, precio, pu, sum(unidades), true, 'conteo', (array_agg(por))[1], max(contado_at)
    FROM _lpc WHERE precio IS NOT NULL AND unidades > 0 GROUP BY 1, 3, 4, 5
  ON CONFLICT (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades)
    DO UPDATE SET unidades = EXCLUDED.unidades, confirmado = true, origen = 'conteo', por = EXCLUDED.por, at = EXCLUDED.at, updated_at = now();

  -- Lo que se movió después de contar se vuelve a aplicar sobre lo contado.
  SELECT array_agg(i.id) INTO v_ids FROM public.inv_movimientos i
    JOIN (SELECT DISTINCT lote_id, vencidos, contado_at FROM _lpc) c ON c.lote_id = i.lote_id AND c.vencidos = i.vencidos
   WHERE i.erp_sucursal_id = v_erp AND i.ocurrido_at > c.contado_at
     AND i.id <= (SELECT ultimo_mov_id FROM public.lote_precio_estado WHERE id);
  IF v_ids IS NOT NULL THEN
    DELETE FROM public.lote_precio_movimientos WHERE mov_id = ANY (v_ids);
    PERFORM public.lote_precios_aplicar(v_ids);
  END IF;
  RETURN json_build_object('lotes', v_lotes, 'lotes_nuevos', v_nuevos, 'movimientos', coalesce(cardinality(v_ids), 0));
END $function$;

-- Los precios que se le conocen a un lote, para proponerlos al contar.
-- `confirmado_en_sucursal`: confirmado aquí; `confirmado`: en cualquiera.
CREATE FUNCTION public.lote_precios_conocidos(p_producto integer, p_lote text, p_sucursal bigint)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_erp smallint; v_lote bigint; v_ex numeric;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT (SELECT public.auth_has_module_permission('inventario', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT m.erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map m WHERE m.branch_id = p_sucursal ORDER BY m.es_bodega LIMIT 1;
  SELECT l.id INTO v_lote FROM public.lotes l WHERE l.product_id = p_producto AND l.lote = public.lote_normal(p_lote) AND l.lote <> 'INICIAL';
  SELECT coalesce(sum(e.existencia), 0) INTO v_ex FROM public.lote_existencias e WHERE e.lote_id = v_lote AND e.erp_sucursal_id = v_erp AND NOT e.vencidos;
  RETURN (
    WITH p AS (
      SELECT x.vineta, x.vineta_unidades,
             coalesce(sum(x.unidades) FILTER (WHERE x.erp_sucursal_id = v_erp), 0) AS unidades,
             bool_or(x.confirmado) AS confirmado,
             coalesce(bool_or(x.confirmado AND x.unidades > 0) FILTER (WHERE x.erp_sucursal_id = v_erp), false) AS aqui
        FROM public.lote_precios x WHERE x.lote_id = v_lote AND NOT x.vencidos GROUP BY 1, 2
    )
    SELECT json_build_object(
      'precios', coalesce(json_agg(json_build_object('precio', vineta, 'precio_unidades', vineta_unidades, 'unidades', unidades,
                                                     'confirmado', confirmado, 'confirmado_en_sucursal', aqui)
                                   ORDER BY aqui DESC, confirmado DESC, vineta), '[]'::json),
      'existencia', v_ex,
      'sin_confirmar', greatest(v_ex - coalesce(sum(unidades), 0), 0),
      'por_confirmar', coalesce(sum(unidades), 0) > v_ex)
    FROM p);
END $function$;

DO $g$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['lote_precio_hora(text,text,text,timestamptz)', 'lote_precios_aplicar(bigint[])', 'lote_precios_al_mover()',
                           'lote_precios_fijar_por_conteo(text,uuid,bigint,jsonb)', 'lote_precios_conocidos(integer,text,bigint)'] LOOP
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.' || f || ' FROM PUBLIC, anon, authenticated';
    IF f <> 'lote_precios_al_mover()' THEN EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO service_role'; END IF;
  END LOOP;
END $g$;
GRANT EXECUTE ON FUNCTION public.lote_precios_conocidos(integer, text, bigint) TO authenticated;

-- Lo que ya se sabe por las compras: los precios de cada lote comprado, donde
-- queda existencia. Con un solo precio, y si lo comprado cubre todo lo que
-- queda, sus unidades son ésas. Con varios no se sabe cuántas hay de cada uno:
-- nacen en 0 y el lote sale por confirmar.
WITH c AS (
  SELECT cr.erp_product_id AS product_id, public.lote_normal(coalesce(x.v->>'lote', cr.lote)) AS lote,
         coalesce(nullif(x.v->>'vineta', '')::numeric, cr.vineta)::numeric(12,2) AS vineta, coalesce(cr.unidades_por_presentacion, 1) AS pu,
         coalesce(nullif(x.v->>'unidades', '')::numeric, cr.unidades) AS unidades, cr.cargado_por
    FROM public.compra_registro cr
    LEFT JOIN LATERAL jsonb_array_elements(coalesce(cr.lotes, '[]')) x(v) ON true
   WHERE cr.uso = 'venta' AND cr.tipo IN ('producto', 'regalo') AND cr.erp_product_id IS NOT NULL
), g AS (
  SELECT l.id AS lote_id, c.vineta, c.pu, (array_agg(c.cargado_por))[1] AS por,
         count(*) OVER (PARTITION BY l.id) AS n, sum(sum(c.unidades)) OVER (PARTITION BY l.id) AS comprado
    FROM c JOIN public.lotes l ON l.product_id = c.product_id AND l.lote = c.lote AND l.lote <> 'INICIAL' AND l.origen <> 'interno'
   WHERE c.vineta > 0 AND c.pu > 0 GROUP BY 1, 2, 3
), e AS (
  SELECT x.*, sum(x.existencia) OVER (PARTITION BY x.lote_id) AS total FROM public.lote_existencias x WHERE x.existencia > 0
)
INSERT INTO public.lote_precios (lote_id, erp_sucursal_id, vencidos, vineta, vineta_unidades, unidades, confirmado, origen, por)
SELECT g.lote_id, e.erp_sucursal_id, e.vencidos, g.vineta, g.pu,
       CASE WHEN g.n = 1 AND g.comprado >= e.total THEN e.existencia ELSE 0 END,
       g.n = 1 AND g.comprado >= e.total, 'compra', g.por
  FROM g JOIN e ON e.lote_id = g.lote_id;

-- Escritos aquí: el entorno de pruebas no los da solo, como producción.
GRANT SELECT ON public.lote_precios, public.lote_precio_conteos, public.lote_precio_movimientos, public.lote_precio_fallas, public.lote_precio_estado TO authenticated;
GRANT ALL ON public.lote_precios, public.lote_precio_conteos, public.lote_precio_movimientos, public.lote_precio_fallas, public.lote_precio_estado TO service_role;
