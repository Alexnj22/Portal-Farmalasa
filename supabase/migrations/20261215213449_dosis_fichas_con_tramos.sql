SET lock_timeout = '5s';

-- Fichas de dosis por principio activo (cambio 17 rediseñado, decisión del
-- usuario 2026-12-15): Salvi escribe el borrador, la médico lo aprueba.
--
--   · dosis_equivalencias: el mismo medicamento escrito distinto en los
--     productos («ACETAMINOFEN» = PARACETAMOL, «CARBOXIMETILCISTENIA» =
--     CARBOCISTEINA, «VEHICULO CBP» no cuenta). Salvi las PROPONE; cuentan
--     para la calculadora sólo las confirmadas. Nunca se tocan los productos.
--   · dosis_fichas: el estado de la ficha de un principio activo
--     (borrador / borrador_salvi → aprobada / descartada), con quién y cuándo.
--   · dosis_reglas son los TRAMOS de la ficha; suman rango de dosis (mg–
--     mg_hasta), tope por kilo al día, vía, forma, fuente y origen.
--   · Corregir y validar un tramo lo deja aprobado por quien lo corrigió; la
--     ficha queda aprobada cuando no le queda ningún tramo en borrador.
--   · La calculadora sólo usa tramos validados, y devuelve ml, frascos y la
--     concentración del producto; sin concentración validada, lo dice y
--     sugiere pedirla con reportar_error_producto.

-- ── Equivalencias ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.dosis_equivalencias (
  nombre text PRIMARY KEY CHECK (nombre = upper(nombre) AND btrim(nombre) <> ''),
  canonico text NOT NULL CHECK (canonico = upper(canonico)),   -- '' = no cuenta (excipiente)
  estado text NOT NULL DEFAULT 'propuesta' CHECK (estado IN ('propuesta', 'confirmada', 'descartada')),
  origen text NOT NULL DEFAULT 'manual' CHECK (origen IN ('salvi', 'manual')),
  revisada_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  revisada_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dosis_equivalencias_canonico_idx ON public.dosis_equivalencias (canonico);
ALTER TABLE public.dosis_equivalencias ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dosis_equivalencias_select ON public.dosis_equivalencias;
CREATE POLICY dosis_equivalencias_select ON public.dosis_equivalencias FOR SELECT TO authenticated USING (true);

-- ── Fichas ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.dosis_fichas (
  clave text PRIMARY KEY CHECK (clave = upper(clave) AND length(clave) >= 3),
  estado text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'borrador_salvi', 'aprobada', 'descartada')),
  origen text NOT NULL DEFAULT 'manual' CHECK (origen IN ('salvi', 'manual')),
  fuente text CHECK (fuente IS NULL OR length(fuente) <= 300),
  notas text CHECK (notas IS NULL OR length(notas) <= 500),
  creada_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  aprobada_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  aprobada_at timestamptz,
  descartada_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  descartada_at timestamptz,
  motivo_descarte text CHECK (motivo_descarte IS NULL OR length(motivo_descarte) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (estado <> 'aprobada' OR (aprobada_por IS NOT NULL AND aprobada_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS dosis_fichas_estado_idx ON public.dosis_fichas (estado);
ALTER TABLE public.dosis_fichas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dosis_fichas_select ON public.dosis_fichas;
CREATE POLICY dosis_fichas_select ON public.dosis_fichas FOR SELECT TO authenticated USING (true);

-- ── Tramos (las reglas de siempre, con lo que faltaba) ──────────────────────
ALTER TABLE public.dosis_reglas
  ADD COLUMN IF NOT EXISTS mg_hasta numeric,
  ADD COLUMN IF NOT EXISTS max_dia_mg_kg numeric CHECK (max_dia_mg_kg IS NULL OR max_dia_mg_kg > 0),
  ADD COLUMN IF NOT EXISTS via text NOT NULL DEFAULT 'oral'
    CHECK (via IN ('oral', 'rectal', 'topica', 'oftalmica', 'otica', 'nasal', 'inhalada', 'intramuscular', 'intravenosa', 'subcutanea')),
  ADD COLUMN IF NOT EXISTS forma text CHECK (forma IS NULL OR length(forma) <= 60),
  ADD COLUMN IF NOT EXISTS fuente text CHECK (fuente IS NULL OR length(fuente) <= 300),
  ADD COLUMN IF NOT EXISTS origen text NOT NULL DEFAULT 'manual' CHECK (origen IN ('salvi', 'manual'));
ALTER TABLE public.dosis_reglas DROP CONSTRAINT IF EXISTS dosis_reglas_mg_hasta_check;
ALTER TABLE public.dosis_reglas ADD CONSTRAINT dosis_reglas_mg_hasta_check CHECK (mg_hasta IS NULL OR mg_hasta >= mg);
CREATE INDEX IF NOT EXISTS dosis_reglas_clave_idx ON public.dosis_reglas (clave, estado);

-- ── La clave de dosis de un producto, con las equivalencias ────────────────
CREATE OR REPLACE FUNCTION public.dosis_claves(p_solo_confirmadas boolean DEFAULT true)
RETURNS TABLE (product_id integer, clave text)
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  WITH m AS (
    SELECT a.product_id, upper(regexp_replace(btrim(public.f_unaccent(a.nombre)), '\s+', ' ', 'g')) AS m
      FROM public.product_active_principles a
  ), x AS (
    SELECT m.product_id, CASE WHEN e.nombre IS NULL THEN m.m ELSE nullif(e.canonico, '') END AS k
      FROM m LEFT JOIN public.dosis_equivalencias e
        ON e.nombre = m.m AND (e.estado = 'confirmada' OR (NOT p_solo_confirmadas AND e.estado = 'propuesta'))
  )
  SELECT x.product_id, string_agg(DISTINCT x.k, ' + ' ORDER BY x.k)
    FROM x WHERE x.k IS NOT NULL AND length(x.k) >= 3 AND x.k NOT LIKE 'NO APLICA%' AND x.k <> 'INSUMO'
   GROUP BY x.product_id;
$$;

CREATE OR REPLACE FUNCTION public.dosis_clave(p_product integer, p_solo_confirmadas boolean DEFAULT true)
RETURNS text
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT nullif(string_agg(DISTINCT x.k, ' + ' ORDER BY x.k), '')
    FROM (SELECT CASE WHEN e.nombre IS NULL THEN m.m ELSE nullif(e.canonico, '') END AS k
            FROM (SELECT upper(regexp_replace(btrim(public.f_unaccent(a.nombre)), '\s+', ' ', 'g')) AS m
                    FROM public.product_active_principles a WHERE a.product_id = p_product) m
            LEFT JOIN public.dosis_equivalencias e
              ON e.nombre = m.m AND (e.estado = 'confirmada' OR (NOT p_solo_confirmadas AND e.estado = 'propuesta'))) x
   WHERE x.k IS NOT NULL AND length(x.k) >= 3 AND x.k NOT LIKE 'NO APLICA%' AND x.k <> 'INSUMO';
$$;
REVOKE EXECUTE ON FUNCTION public.dosis_claves(boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_clave(integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dosis_claves(boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_clave(integer, boolean) TO authenticated, service_role;

-- La concentración de un producto, en palabras («120 mg/5 ml»).
CREATE OR REPLACE FUNCTION public.dosis_concentracion_texto(p_unidad text, p_mg numeric)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public, extensions
AS $$
  SELECT CASE WHEN p_mg IS NULL THEN NULL
              WHEN p_unidad = 'ml' THEN trim_scale(round(p_mg * 5, 2))::text || ' mg/5 ml'
              WHEN p_unidad = 'gota' THEN trim_scale(round(p_mg, 3))::text || ' mg por gota'
              WHEN p_unidad = 'capsula' THEN trim_scale(round(p_mg, 2))::text || ' mg por cápsula'
              ELSE trim_scale(round(p_mg, 2))::text || ' mg por ' || p_unidad END;
$$;

-- El estado de la ficha sigue a sus tramos.
CREATE OR REPLACE FUNCTION public.dosis_ficha_sincronizar(p_clave text, p_emp uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_borr int; v_val int; f public.dosis_fichas;
BEGIN
  IF p_clave IS NULL THEN RETURN; END IF;
  SELECT count(*) FILTER (WHERE estado = 'borrador'), count(*) FILTER (WHERE estado = 'validada')
    INTO v_borr, v_val FROM public.dosis_reglas WHERE clave = p_clave;
  SELECT * INTO f FROM public.dosis_fichas WHERE clave = p_clave FOR UPDATE;
  IF f.clave IS NULL THEN
    IF v_borr + v_val = 0 THEN RETURN; END IF;
    INSERT INTO public.dosis_fichas (clave, estado, origen, creada_por, aprobada_por, aprobada_at)
    VALUES (p_clave, CASE WHEN v_borr = 0 THEN 'aprobada' ELSE 'borrador' END, 'manual', p_emp,
            CASE WHEN v_borr = 0 THEN p_emp END, CASE WHEN v_borr = 0 THEN now() END);
    RETURN;
  END IF;
  IF v_borr = 0 AND v_val > 0 AND f.estado <> 'aprobada' THEN
    UPDATE public.dosis_fichas SET estado = 'aprobada', aprobada_por = p_emp, aprobada_at = now(),
           descartada_por = NULL, descartada_at = NULL, motivo_descarte = NULL, updated_at = now(),
           notas = CASE WHEN notas LIKE 'Borrador de Salvi%' THEN NULL ELSE notas END
     WHERE clave = p_clave;
  ELSIF v_borr > 0 AND f.estado IN ('aprobada', 'descartada') THEN
    UPDATE public.dosis_fichas SET estado = 'borrador', aprobada_por = NULL, aprobada_at = NULL, updated_at = now()
     WHERE clave = p_clave;
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public.dosis_ficha_sincronizar(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dosis_ficha_sincronizar(text, uuid) TO service_role;

-- ── Guardar un tramo (la firma suma lo nuevo, con valores por defecto) ─────
DROP FUNCTION IF EXISTS public.dosis_regla_guardar(bigint, text, text, numeric, integer, integer, integer, integer, numeric, numeric, numeric, numeric, text, text, boolean);
CREATE OR REPLACE FUNCTION public.dosis_regla_guardar(
  p_id bigint, p_clave text, p_modo text, p_mg numeric, p_tomas_dia integer, p_dias integer,
  p_edad_min_meses integer DEFAULT NULL, p_edad_max_meses integer DEFAULT NULL,
  p_peso_min_kg numeric DEFAULT NULL, p_peso_max_kg numeric DEFAULT NULL,
  p_max_toma_mg numeric DEFAULT NULL, p_max_dia_mg numeric DEFAULT NULL,
  p_molecula_ref text DEFAULT NULL, p_notas text DEFAULT NULL, p_validar boolean DEFAULT false,
  p_mg_hasta numeric DEFAULT NULL, p_max_dia_mg_kg numeric DEFAULT NULL, p_via text DEFAULT 'oral',
  p_forma text DEFAULT NULL, p_fuente text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp uuid := public.auth_employee_id(); v_id bigint; v_antes text;
  v_clave text := upper(regexp_replace(btrim(public.f_unaccent(coalesce(p_clave, ''))), '\s+', ' ', 'g'));
BEGIN
  IF NOT public.dosis_valida(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF length(v_clave) < 3 THEN RAISE EXCEPTION 'Elige el principio activo.'; END IF;
  IF p_modo = 'mg_kg' AND p_peso_min_kg IS NULL AND p_peso_max_kg IS NULL AND p_max_toma_mg IS NULL THEN
    RAISE EXCEPTION 'Una dosis por kilo necesita un tope por toma o un rango de peso.';
  END IF;
  IF p_mg_hasta IS NOT NULL AND p_mg_hasta < p_mg THEN RAISE EXCEPTION 'La dosis «hasta» no puede ser menor que la «desde».'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.dosis_reglas (clave, molecula_ref, edad_min_meses, edad_max_meses, peso_min_kg, peso_max_kg,
                                     modo, mg, mg_hasta, tomas_dia, dias, max_toma_mg, max_dia_mg, max_dia_mg_kg,
                                     via, forma, fuente, notas, estado, creada_por, validada_por, validada_at)
    VALUES (v_clave, nullif(upper(btrim(p_molecula_ref)), ''), p_edad_min_meses, p_edad_max_meses, p_peso_min_kg, p_peso_max_kg,
            p_modo, p_mg, p_mg_hasta, p_tomas_dia, p_dias, p_max_toma_mg, p_max_dia_mg, p_max_dia_mg_kg,
            coalesce(p_via, 'oral'), nullif(btrim(p_forma), ''), nullif(btrim(p_fuente), ''), nullif(btrim(p_notas), ''),
            CASE WHEN p_validar THEN 'validada' ELSE 'borrador' END, v_emp,
            CASE WHEN p_validar THEN v_emp END, CASE WHEN p_validar THEN now() END)
    RETURNING id INTO v_id;
  ELSE
    SELECT clave INTO v_antes FROM public.dosis_reglas WHERE id = p_id;
    UPDATE public.dosis_reglas SET clave = v_clave, molecula_ref = nullif(upper(btrim(p_molecula_ref)), ''),
           edad_min_meses = p_edad_min_meses, edad_max_meses = p_edad_max_meses,
           peso_min_kg = p_peso_min_kg, peso_max_kg = p_peso_max_kg, modo = p_modo, mg = p_mg, mg_hasta = p_mg_hasta,
           tomas_dia = p_tomas_dia, dias = p_dias, max_toma_mg = p_max_toma_mg, max_dia_mg = p_max_dia_mg,
           max_dia_mg_kg = p_max_dia_mg_kg, via = coalesce(p_via, 'oral'), forma = nullif(btrim(p_forma), ''),
           fuente = coalesce(nullif(btrim(p_fuente), ''), fuente), notas = nullif(btrim(p_notas), ''),
           estado = CASE WHEN p_validar THEN 'validada' ELSE 'borrador' END,
           validada_por = CASE WHEN p_validar THEN v_emp END, validada_at = CASE WHEN p_validar THEN now() END,
           updated_at = now()
     WHERE id = p_id AND estado <> 'retirada'
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Esa regla no existe o está retirada.'; END IF;
  END IF;
  PERFORM public.dosis_ficha_sincronizar(v_clave, v_emp);
  IF v_antes IS DISTINCT FROM v_clave THEN PERFORM public.dosis_ficha_sincronizar(v_antes, v_emp); END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, CASE WHEN p_validar THEN 'DOSIS_REGLA_VALIDADA' ELSE 'DOSIS_REGLA_GUARDADA' END, v_id::text,
          jsonb_build_object('clave', v_clave, 'modo', p_modo, 'mg', p_mg, 'mg_hasta', p_mg_hasta, 'tomas_dia', p_tomas_dia, 'dias', p_dias), 'ADMIN_PANEL');
  RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION public.dosis_regla_guardar(bigint, text, text, numeric, integer, integer, integer, integer, numeric, numeric, numeric, numeric, text, text, boolean, numeric, numeric, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dosis_regla_guardar(bigint, text, text, numeric, integer, integer, integer, integer, numeric, numeric, numeric, numeric, text, text, boolean, numeric, numeric, text, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.dosis_regla_retirar(p_id bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_emp uuid := public.auth_employee_id(); v_clave text;
BEGIN
  IF NOT public.dosis_valida(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  UPDATE public.dosis_reglas SET estado = 'retirada', updated_at = now() WHERE id = p_id AND estado <> 'retirada'
  RETURNING clave INTO v_clave;
  IF v_clave IS NULL THEN RAISE EXCEPTION 'Esa regla no existe o ya está retirada.'; END IF;
  PERFORM public.dosis_ficha_sincronizar(v_clave, v_emp);
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'DOSIS_REGLA_RETIRADA', p_id::text, '{}'::jsonb, 'ADMIN_PANEL');
END $$;

-- ── Aprobar o descartar la ficha entera ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.dosis_ficha_aprobar(p_clave text, p_confirmar_nombres boolean DEFAULT true)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_emp uuid := public.auth_employee_id(); v_clave text := upper(btrim(coalesce(p_clave, ''))); v_n int; v_nom int := 0;
BEGIN
  IF NOT public.dosis_valida(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM public.dosis_fichas WHERE clave = v_clave FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa ficha no existe.'; END IF;
  UPDATE public.dosis_reglas SET estado = 'validada', validada_por = v_emp, validada_at = now(), updated_at = now()
   WHERE clave = v_clave AND estado = 'borrador';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF NOT EXISTS (SELECT 1 FROM public.dosis_reglas WHERE clave = v_clave AND estado = 'validada') THEN
    RAISE EXCEPTION 'La ficha no tiene ningún tramo.';
  END IF;
  -- Los nombres que Salvi propuso como este principio activo cuentan desde ya.
  IF p_confirmar_nombres THEN
    UPDATE public.dosis_equivalencias SET estado = 'confirmada', revisada_por = v_emp, revisada_at = now()
     WHERE estado = 'propuesta' AND canonico <> '' AND canonico = ANY (string_to_array(v_clave, ' + '));
    GET DIAGNOSTICS v_nom = ROW_COUNT;
  END IF;
  -- El aviso de «borrador» no sigue en la ficha aprobada.
  UPDATE public.dosis_fichas SET estado = 'aprobada', aprobada_por = v_emp, aprobada_at = now(),
         descartada_por = NULL, descartada_at = NULL, motivo_descarte = NULL, updated_at = now(),
         notas = CASE WHEN notas LIKE 'Borrador de Salvi%' THEN NULL ELSE notas END
   WHERE clave = v_clave;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'DOSIS_FICHA_APROBADA', v_clave, jsonb_build_object('tramos_validados', v_n, 'nombres_confirmados', v_nom), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'clave', v_clave, 'tramos_validados', v_n, 'nombres_confirmados', v_nom);
END $$;

CREATE OR REPLACE FUNCTION public.dosis_ficha_descartar(p_clave text, p_motivo text)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_emp uuid := public.auth_employee_id(); v_clave text := upper(btrim(coalesce(p_clave, '')));
        v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
BEGIN
  IF NOT public.dosis_valida(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF v_motivo IS NULL THEN RAISE EXCEPTION 'Escribe por qué se descarta.'; END IF;
  PERFORM 1 FROM public.dosis_fichas WHERE clave = v_clave FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa ficha no existe.'; END IF;
  UPDATE public.dosis_reglas SET estado = 'retirada', updated_at = now() WHERE clave = v_clave AND estado = 'borrador';
  UPDATE public.dosis_fichas SET estado = 'descartada', descartada_por = v_emp, descartada_at = now(),
         motivo_descarte = left(v_motivo, 300), updated_at = now()
   WHERE clave = v_clave;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'DOSIS_FICHA_DESCARTADA', v_clave, jsonb_build_object('motivo', v_motivo), 'ADMIN_PANEL');
  RETURN json_build_object('ok', true, 'clave', v_clave);
END $$;

-- ── Equivalencias: confirmar, descartar o proponer a mano ──────────────────
CREATE OR REPLACE FUNCTION public.dosis_equivalencia_decidir(p_nombre text, p_confirmar boolean, p_canonico text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp uuid := public.auth_employee_id();
  v_nom text := upper(regexp_replace(btrim(public.f_unaccent(coalesce(p_nombre, ''))), '\s+', ' ', 'g'));
  v_can text := CASE WHEN p_canonico IS NULL THEN NULL ELSE upper(regexp_replace(btrim(public.f_unaccent(p_canonico)), '\s+', ' ', 'g')) END;
BEGIN
  IF NOT public.dosis_valida(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF v_nom = '' THEN RAISE EXCEPTION 'Falta el nombre.'; END IF;
  IF v_can IS NOT NULL AND v_can = v_nom THEN RAISE EXCEPTION 'Ese nombre ya es el principio activo.'; END IF;
  INSERT INTO public.dosis_equivalencias (nombre, canonico, estado, origen, revisada_por, revisada_at)
  VALUES (v_nom, coalesce(v_can, ''), CASE WHEN p_confirmar THEN 'confirmada' ELSE 'descartada' END, 'manual', v_emp, now())
  ON CONFLICT (nombre) DO UPDATE SET canonico = coalesce(v_can, dosis_equivalencias.canonico),
         estado = EXCLUDED.estado, revisada_por = v_emp, revisada_at = now();
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, CASE WHEN p_confirmar THEN 'DOSIS_NOMBRE_CONFIRMADO' ELSE 'DOSIS_NOMBRE_DESCARTADO' END, v_nom,
          jsonb_build_object('canonico', v_can), 'ADMIN_PANEL');
  RETURN (SELECT json_build_object('nombre', e.nombre, 'canonico', nullif(e.canonico, ''), 'estado', e.estado)
            FROM public.dosis_equivalencias e WHERE e.nombre = v_nom);
END $$;

-- ── «Por revisar»: borradores ordenados por venta, con su avance ───────────
CREATE OR REPLACE FUNCTION public.dosis_por_revisar()
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.dosis_valida(public.auth_employee_id()) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((
    WITH f AS (SELECT * FROM public.dosis_fichas WHERE estado IN ('borrador', 'borrador_salvi')),
    pc AS (SELECT c.product_id, c.clave FROM public.dosis_claves(false) c JOIN f ON f.clave = c.clave
             JOIN public.products p ON p.id = c.product_id AND p.activo IS DISTINCT FROM false),
    v AS (SELECT i.erp_product_id AS product_id, sum(i.cantidad) AS u
            FROM public.sales_invoice_items i JOIN public.sales_invoices s ON s.id = i.invoice_id
           WHERE i.erp_product_id IN (SELECT product_id FROM pc)
             AND s.fecha >= (now() AT TIME ZONE 'America/El_Salvador')::date - 180
             AND public.venta_valida(s.estado)
           GROUP BY 1)
    SELECT json_agg(to_json(t) ORDER BY t.vendidas_180d DESC, t.clave)
      FROM (SELECT f.clave, f.estado, f.origen, f.fuente, f.notas, f.created_at,
                   (SELECT count(*)::int FROM public.dosis_reglas r WHERE r.clave = f.clave AND r.estado IN ('borrador', 'validada')) AS tramos,
                   (SELECT count(*)::int FROM public.dosis_reglas r WHERE r.clave = f.clave AND r.estado = 'validada') AS tramos_aprobados,
                   (SELECT count(*)::int FROM pc WHERE pc.clave = f.clave) AS productos,
                   (SELECT count(*)::int FROM pc WHERE pc.clave = f.clave
                      AND NOT EXISTS (SELECT 1 FROM public.dosis_producto d WHERE d.product_id = pc.product_id AND d.estado = 'validada')) AS productos_sin_concentracion,
                   (SELECT count(*)::int FROM public.dosis_equivalencias e
                     WHERE e.estado = 'propuesta' AND e.canonico <> '' AND e.canonico = ANY (string_to_array(f.clave, ' + '))) AS nombres_por_confirmar,
                   coalesce((SELECT round(sum(v.u))::int FROM v JOIN pc ON pc.product_id = v.product_id WHERE pc.clave = f.clave), 0) AS vendidas_180d
              FROM f) t), '[]'::json);
END $$;

CREATE OR REPLACE FUNCTION public.dosis_equivalencias_lista(p_estado text DEFAULT 'propuesta')
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.dosis_valida(public.auth_employee_id()) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((SELECT json_agg(json_build_object('nombre', e.nombre, 'canonico', nullif(e.canonico, ''), 'estado', e.estado,
                                                     'origen', e.origen, 'revisada_at', e.revisada_at,
                                                     'productos', (SELECT count(DISTINCT a.product_id)::int FROM public.product_active_principles a
                                                                    WHERE upper(regexp_replace(btrim(public.f_unaccent(a.nombre)), '\s+', ' ', 'g')) = e.nombre))
                                   ORDER BY e.canonico, e.nombre)
                     FROM public.dosis_equivalencias e WHERE p_estado IS NULL OR e.estado = p_estado), '[]'::json);
END $$;

-- ── Consulta: la ficha de un principio activo ───────────────────────────────
-- Sala (preventa) ve sólo lo aprobado; quien valida ve también los borradores.
CREATE OR REPLACE FUNCTION public.dosis_ficha_ver(p_clave text)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp uuid := public.auth_employee_id(); v_val boolean := public.dosis_valida(v_emp);
  v_clave text := upper(regexp_replace(btrim(public.f_unaccent(coalesce(p_clave, ''))), '\s+', ' ', 'g'));
  f public.dosis_fichas;
BEGIN
  IF v_emp IS NULL OR NOT (v_val OR (SELECT public.auth_has_module_permission('preventa', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO f FROM public.dosis_fichas WHERE clave = v_clave;
  IF f.clave IS NULL OR (NOT v_val AND f.estado <> 'aprobada') THEN
    RETURN json_build_object('clave', v_clave, 'aprobada', false);
  END IF;
  RETURN json_build_object(
    'clave', f.clave, 'estado', f.estado, 'aprobada', f.estado = 'aprobada', 'origen', f.origen,
    'fuente', f.fuente, 'notas', f.notas, 'aprobada_at', f.aprobada_at,
    'aprobada_por', (SELECT json_build_object('id', e.id, 'nombre', coalesce(e.nombre_corto, e.name)) FROM public.employees e WHERE e.id = f.aprobada_por),
    'tramos', coalesce((SELECT json_agg(json_build_object(
                 'id', r.id, 'estado', r.estado, 'origen', r.origen,
                 'edad_min_meses', r.edad_min_meses, 'edad_max_meses', r.edad_max_meses,
                 'peso_min_kg', r.peso_min_kg, 'peso_max_kg', r.peso_max_kg,
                 'modo', r.modo, 'mg', r.mg, 'mg_hasta', r.mg_hasta, 'tomas_dia', r.tomas_dia,
                 'cada_horas', round(24.0 / r.tomas_dia, 1), 'dias', r.dias,
                 'max_toma_mg', r.max_toma_mg, 'max_dia_mg', r.max_dia_mg, 'max_dia_mg_kg', r.max_dia_mg_kg,
                 'molecula_ref', r.molecula_ref, 'via', r.via, 'forma', r.forma, 'fuente', r.fuente, 'notas', r.notas)
               ORDER BY r.edad_min_meses NULLS FIRST, r.peso_min_kg NULLS FIRST, r.id)
               FROM public.dosis_reglas r
              WHERE r.clave = f.clave AND (r.estado = 'validada' OR (v_val AND r.estado = 'borrador'))), '[]'::json),
    'productos', coalesce((SELECT json_agg(json_build_object(
                 'product_id', p.id, 'nombre', p.nombre,
                 'concentracion', CASE WHEN d.estado = 'validada' OR v_val THEN public.dosis_concentracion_texto(d.unidad, d.mg_por_unidad) END,
                 'concentracion_validada', d.estado = 'validada') ORDER BY p.nombre)
               FROM public.dosis_claves(NOT v_val) c JOIN public.products p ON p.id = c.product_id AND p.activo IS DISTINCT FROM false
               LEFT JOIN public.dosis_producto d ON d.product_id = p.id
              WHERE c.clave = f.clave), '[]'::json),
    'nombres', coalesce((SELECT json_agg(json_build_object('nombre', e.nombre, 'estado', e.estado) ORDER BY e.nombre)
               FROM public.dosis_equivalencias e
              WHERE e.canonico <> '' AND e.canonico = ANY (string_to_array(f.clave, ' + '))
                AND (e.estado = 'confirmada' OR (v_val AND e.estado = 'propuesta'))), '[]'::json));
END $$;

CREATE OR REPLACE FUNCTION public.dosis_fichas_buscar(p_texto text)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp uuid := public.auth_employee_id(); v_val boolean := public.dosis_valida(v_emp);
  v_q text := upper(regexp_replace(btrim(public.f_unaccent(coalesce(p_texto, ''))), '\s+', ' ', 'g'));
BEGIN
  IF v_emp IS NULL OR NOT (v_val OR (SELECT public.auth_has_module_permission('preventa', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF length(v_q) < 2 THEN RETURN '[]'::json; END IF;
  RETURN coalesce((SELECT json_agg(json_build_object('clave', f.clave, 'estado', f.estado) ORDER BY (position(v_q IN f.clave) = 1) DESC, f.clave)
                     FROM public.dosis_fichas f
                    WHERE (f.estado = 'aprobada' OR (v_val AND f.estado <> 'descartada'))
                      AND (position(v_q IN f.clave) > 0
                           OR EXISTS (SELECT 1 FROM public.dosis_equivalencias e
                                       WHERE e.estado = 'confirmada' AND e.canonico <> ''
                                         AND e.canonico = ANY (string_to_array(f.clave, ' + '))
                                         AND position(v_q IN e.nombre) > 0))), '[]'::json);
END $$;

REVOKE EXECUTE ON FUNCTION public.dosis_ficha_aprobar(text, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_ficha_descartar(text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_equivalencia_decidir(text, boolean, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_por_revisar() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_equivalencias_lista(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_ficha_ver(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_fichas_buscar(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_concentracion_texto(text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dosis_ficha_aprobar(text, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_ficha_descartar(text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_equivalencia_decidir(text, boolean, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_por_revisar() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_equivalencias_lista(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_ficha_ver(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_fichas_buscar(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_concentracion_texto(text, numeric) TO authenticated, service_role;

-- ── La búsqueda del médico y los productos, con las equivalencias ──────────
CREATE OR REPLACE FUNCTION public.dosis_principios_buscar(p_texto text)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_q text := upper(regexp_replace(btrim(public.f_unaccent(coalesce(p_texto, ''))), '\s+', ' ', 'g'));
BEGIN
  IF NOT public.dosis_valida(public.auth_employee_id()) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF length(v_q) < 2 THEN RETURN '[]'::json; END IF;
  RETURN coalesce((
    SELECT json_agg(json_build_object('clave', t.clave, 'productos', t.productos, 'reglas', t.reglas, 'ficha', t.ficha)
                    ORDER BY (position(v_q IN t.clave) = 1) DESC, t.productos DESC, t.clave)
      FROM (
        WITH todas AS (
          SELECT c.clave, count(*)::int AS productos
            FROM public.dosis_claves(false) c JOIN public.products p ON p.id = c.product_id AND p.activo IS DISTINCT FROM false
           GROUP BY c.clave
          UNION ALL SELECT r.clave, 0 FROM public.dosis_reglas r WHERE r.estado <> 'retirada'
          UNION ALL SELECT f.clave, 0 FROM public.dosis_fichas f
        )
        SELECT x.clave, max(x.productos)::int AS productos,
               (SELECT count(*)::int FROM public.dosis_reglas r WHERE r.clave = x.clave AND r.estado <> 'retirada') AS reglas,
               (SELECT f.estado FROM public.dosis_fichas f WHERE f.clave = x.clave) AS ficha
          FROM todas x
         WHERE position(v_q IN x.clave) > 0
         GROUP BY x.clave
         ORDER BY (position(v_q IN x.clave) = 1) DESC, max(x.productos) DESC, x.clave
         LIMIT 30
      ) t), '[]'::json);
END $$;

CREATE OR REPLACE FUNCTION public.dosis_productos_del_principio(p_clave text)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clave text := upper(regexp_replace(btrim(public.f_unaccent(coalesce(p_clave, ''))), '\s+', ' ', 'g'));
BEGIN
  IF NOT public.dosis_valida(public.auth_employee_id()) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF v_clave = '' THEN RETURN '[]'::json; END IF;
  RETURN coalesce((
    SELECT json_agg(to_json(t) ORDER BY t.nombre)
      FROM (
        SELECT p.id AS product_id, p.nombre,
               (SELECT pre.tipo FROM public.product_precios pp JOIN public.presentaciones pre ON pre.id = pp.id_presentacion
                 WHERE pp.product_id = p.id AND pp.activo ORDER BY coalesce(pp.factor, 1), pp.vineta DESC LIMIT 1) AS presentacion,
               (SELECT string_agg(btrim(a.nombre) || coalesce(' ' || nullif(btrim(a.concentracion), ''), ''), ' + ' ORDER BY a.orden NULLS LAST, a.nombre)
                  FROM public.product_active_principles a WHERE a.product_id = p.id) AS concentracion,
               d.unidad, d.mg_por_unidad, d.unidades_por_empaque, d.estado,
               public.dosis_concentracion_texto(d.unidad, d.mg_por_unidad) AS concentracion_dosis
          FROM public.dosis_claves(false) c
          JOIN public.products p ON p.id = c.product_id AND p.activo IS DISTINCT FROM false
          LEFT JOIN public.dosis_producto d ON d.product_id = p.id
         WHERE c.clave = v_clave
      ) t), '[]'::json);
END $$;

-- ── La calculadora ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.dosis_calcular(p_product integer, p_edad_meses integer DEFAULT NULL, p_peso_kg numeric DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clave text; v_n int; r public.dosis_reglas; c public.dosis_producto;
  v_min numeric; v_max numeric; v_tope boolean := false; v_cap numeric;
  v_ut numeric; v_ut_r numeric; v_ut_max numeric; v_ut_max_r numeric; v_total numeric; v_motivo text;
  v_pedir json;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  v_clave := public.dosis_clave(p_product, true);
  IF v_clave IS NULL THEN RETURN json_build_object('calcula', false, 'motivo', 'El producto no tiene principio activo.'); END IF;
  SELECT count(*) INTO v_n FROM public.dosis_reglas WHERE clave = v_clave AND estado = 'validada';
  IF v_n = 0 THEN RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Sin ficha aprobada por el médico para este principio activo.'); END IF;
  IF p_edad_meses IS NULL AND EXISTS (SELECT 1 FROM public.dosis_reglas WHERE clave = v_clave AND estado = 'validada'
                                        AND (edad_min_meses IS NOT NULL OR edad_max_meses IS NOT NULL)) THEN
    RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Falta la edad.');
  END IF;
  -- El peso se pide sólo si el tramo de esa edad lo necesita.
  IF p_peso_kg IS NULL AND EXISTS (SELECT 1 FROM public.dosis_reglas WHERE clave = v_clave AND estado = 'validada'
                                     AND (edad_min_meses IS NULL OR p_edad_meses >= edad_min_meses)
                                     AND (edad_max_meses IS NULL OR p_edad_meses <= edad_max_meses)
                                     AND (modo = 'mg_kg' OR peso_min_kg IS NOT NULL OR peso_max_kg IS NOT NULL OR max_dia_mg_kg IS NOT NULL)) THEN
    RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Falta el peso.');
  END IF;
  SELECT count(*) INTO v_n FROM public.dosis_reglas
   WHERE clave = v_clave AND estado = 'validada'
     AND (edad_min_meses IS NULL OR p_edad_meses >= edad_min_meses) AND (edad_max_meses IS NULL OR p_edad_meses <= edad_max_meses)
     AND (peso_min_kg IS NULL OR p_peso_kg >= peso_min_kg) AND (peso_max_kg IS NULL OR p_peso_kg <= peso_max_kg);
  IF v_n = 0 THEN RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Ningún tramo aprobado cubre esa edad y ese peso: consulta al médico.'); END IF;
  IF v_n > 1 THEN RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Hay más de un tramo para esa edad y ese peso: el médico tiene que revisarlos.'); END IF;
  SELECT * INTO r FROM public.dosis_reglas
   WHERE clave = v_clave AND estado = 'validada'
     AND (edad_min_meses IS NULL OR p_edad_meses >= edad_min_meses) AND (edad_max_meses IS NULL OR p_edad_meses <= edad_max_meses)
     AND (peso_min_kg IS NULL OR p_peso_kg >= peso_min_kg) AND (peso_max_kg IS NULL OR p_peso_kg <= peso_max_kg);

  v_min := CASE r.modo WHEN 'mg_kg' THEN r.mg * p_peso_kg ELSE r.mg END;
  v_max := CASE r.modo WHEN 'mg_kg' THEN coalesce(r.mg_hasta, r.mg) * p_peso_kg ELSE coalesce(r.mg_hasta, r.mg) END;
  -- Topes: por toma, por día y por kilo al día.
  v_cap := least(coalesce(r.max_toma_mg, 'infinity'::numeric),
                 coalesce(r.max_dia_mg / r.tomas_dia, 'infinity'::numeric),
                 coalesce(r.max_dia_mg_kg * p_peso_kg / r.tomas_dia, 'infinity'::numeric));
  IF v_max > v_cap THEN v_max := v_cap; v_tope := true; END IF;
  IF v_min > v_cap THEN v_min := v_cap; v_tope := true; END IF;

  SELECT * INTO c FROM public.dosis_producto WHERE product_id = p_product AND estado = 'validada';
  IF c.product_id IS NOT NULL THEN
    v_ut := v_min / c.mg_por_unidad;
    v_ut_max := v_max / c.mg_por_unidad;
    -- Se redondea HACIA ABAJO a la media unidad (0.5 ml, media tableta): nunca más de lo calculado.
    v_ut_r := floor(v_ut * 2) / 2;
    v_ut_max_r := floor(v_ut_max * 2) / 2;
    IF v_ut_r = 0 THEN v_ut_r := NULL; END IF;
    IF v_ut_max_r = 0 THEN v_ut_max_r := NULL; END IF;
    -- Para comprar, la toma más alta del rango: que no falte.
    v_total := CASE WHEN r.dias IS NOT NULL AND coalesce(v_ut_max_r, v_ut_r) IS NOT NULL
                    THEN coalesce(v_ut_max_r, v_ut_r) * r.tomas_dia * r.dias END;
  ELSE
    v_pedir := json_build_object('product_id', p_product, 'tipo', 'presentacion',
                                 'detalle', 'Falta la concentración del producto para calcular la dosis en ml o unidades.');
  END IF;
  v_motivo := CASE WHEN c.product_id IS NULL AND EXISTS (SELECT 1 FROM public.dosis_producto WHERE product_id = p_product)
                     THEN 'La concentración de este producto está por revisar: la dosis va sólo en mg.'
                   WHEN c.product_id IS NULL THEN 'Este producto no tiene la concentración: la dosis va sólo en mg. Puedes pedirla.'
                   WHEN v_ut_r IS NULL THEN 'La dosis es menor que media unidad de este producto: consulta al médico.'
                   WHEN r.dias IS NULL THEN 'La ficha no fija días de tratamiento.' END;

  RETURN json_build_object(
    'calcula', true, 'principio', v_clave, 'regla_id', r.id, 'molecula_ref', r.molecula_ref,
    'mg_toma', round(v_min, 2), 'mg_toma_hasta', CASE WHEN v_max > v_min THEN round(v_max, 2) END,
    'tomas_dia', r.tomas_dia, 'cada_horas', round(24.0 / r.tomas_dia, 1),
    'mg_dia', round(v_min * r.tomas_dia, 2), 'mg_dia_hasta', CASE WHEN v_max > v_min THEN round(v_max * r.tomas_dia, 2) END,
    'dias', r.dias, 'con_tope', v_tope, 'notas', r.notas, 'via', r.via, 'forma', r.forma, 'fuente', r.fuente,
    'unidad', c.unidad, 'concentracion', public.dosis_concentracion_texto(c.unidad, c.mg_por_unidad),
    'unidades_toma_exactas', round(v_ut, 3), 'unidades_toma', round(v_ut_r, 1),
    'unidades_toma_hasta', CASE WHEN v_ut_max_r > v_ut_r THEN round(v_ut_max_r, 1) END,
    'ml_toma', CASE WHEN c.unidad = 'ml' THEN round(v_ut_r, 1) END,
    'ml_toma_hasta', CASE WHEN c.unidad = 'ml' AND v_ut_max_r > v_ut_r THEN round(v_ut_max_r, 1) END,
    'unidades_tratamiento', round(v_total, 1),
    'ml_tratamiento', CASE WHEN c.unidad = 'ml' THEN round(v_total, 1) END,
    'empaques', CASE WHEN v_total IS NOT NULL THEN ceil(v_total / c.unidades_por_empaque) END,
    'frascos', CASE WHEN v_total IS NOT NULL AND c.unidad = 'ml' THEN ceil(v_total / c.unidades_por_empaque) END,
    'pedir_concentracion', v_pedir,
    'motivo', v_motivo);
END $$;
