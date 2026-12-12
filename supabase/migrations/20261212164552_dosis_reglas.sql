SET lock_timeout = '5s';
-- Ola de la venta (17): reglas de dosis por principio activo, por edad y peso
-- (usuario, 2026-12-12). Las escribe y VALIDA el médico consultante (cargo 24)
-- o el supervisor del departamento médico (22). SIN REGLA VALIDADA NO SE
-- CALCULA: la función dice por qué y no inventa un número.
--
-- Dos piezas, las dos validadas:
--  · `dosis_reglas`: por clave de principio activo (`principio_clave`, la misma
--    de las descripciones), un rango de edad y de peso, mg por toma (fijos o
--    por kg), tomas al día, días de tratamiento y los topes.
--  · `dosis_producto`: el contenido de cada producto —mg de la molécula de
--    referencia por unidad (tableta, ml…) y unidades por empaque—. Sin él se
--    da la dosis en mg pero no en unidades ni la cantidad del tratamiento.

CREATE OR REPLACE FUNCTION public.dosis_valida(p_employee uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  SELECT EXISTS (SELECT 1 FROM public.employees e
                  WHERE e.id = p_employee AND e.status = 'ACTIVO'
                    AND (e.role_id IN (24, 22) OR e.secondary_role_id IN (24, 22)));
$f$;

CREATE TABLE IF NOT EXISTS public.dosis_reglas (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  clave           text NOT NULL,
  molecula_ref    text,
  edad_min_meses  integer CHECK (edad_min_meses IS NULL OR edad_min_meses >= 0),
  edad_max_meses  integer CHECK (edad_max_meses IS NULL OR edad_max_meses >= 0),
  peso_min_kg     numeric CHECK (peso_min_kg IS NULL OR peso_min_kg > 0),
  peso_max_kg     numeric CHECK (peso_max_kg IS NULL OR peso_max_kg > 0),
  modo            text NOT NULL CHECK (modo IN ('mg_kg', 'fija')),
  mg              numeric NOT NULL CHECK (mg > 0),
  tomas_dia       integer NOT NULL CHECK (tomas_dia BETWEEN 1 AND 12),
  dias            integer CHECK (dias IS NULL OR dias BETWEEN 1 AND 180),
  max_toma_mg     numeric CHECK (max_toma_mg IS NULL OR max_toma_mg > 0),
  max_dia_mg      numeric CHECK (max_dia_mg IS NULL OR max_dia_mg > 0),
  notas           text CHECK (notas IS NULL OR length(notas) <= 300),
  estado          text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'validada', 'retirada')),
  creada_por      uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  validada_por    uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  validada_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (edad_min_meses IS NULL OR edad_max_meses IS NULL OR edad_min_meses <= edad_max_meses),
  CHECK (peso_min_kg IS NULL OR peso_max_kg IS NULL OR peso_min_kg <= peso_max_kg),
  CHECK (estado <> 'validada' OR (validada_por IS NOT NULL AND validada_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS dosis_reglas_clave_idx ON public.dosis_reglas (clave, estado);
CREATE INDEX IF NOT EXISTS dosis_reglas_creada_por_idx ON public.dosis_reglas (creada_por);
CREATE INDEX IF NOT EXISTS dosis_reglas_validada_por_idx ON public.dosis_reglas (validada_por);
DROP TRIGGER IF EXISTS dosis_reglas_updated_at ON public.dosis_reglas;
CREATE TRIGGER dosis_reglas_updated_at BEFORE UPDATE ON public.dosis_reglas
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
ALTER TABLE public.dosis_reglas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dosis_reglas_select ON public.dosis_reglas;
CREATE POLICY dosis_reglas_select ON public.dosis_reglas FOR SELECT TO authenticated
  USING (estado = 'validada' OR (SELECT public.dosis_valida(public.auth_employee_id())));
REVOKE ALL ON public.dosis_reglas FROM anon;
COMMENT ON TABLE public.dosis_reglas IS
  'Dosis por principio activo (clave de principio_clave), edad y peso. Sólo se calcula con reglas validadas por el médico consultante (dosis_valida). Se escribe por dosis_regla_guardar.';

CREATE TABLE IF NOT EXISTS public.dosis_producto (
  product_id            integer PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  unidad                text NOT NULL CHECK (unidad IN ('tableta', 'capsula', 'ml', 'sobre', 'gota', 'supositorio', 'ampolla', 'aplicacion')),
  mg_por_unidad         numeric NOT NULL CHECK (mg_por_unidad > 0),
  unidades_por_empaque  numeric NOT NULL CHECK (unidades_por_empaque > 0),
  estado                text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'validada')),
  validada_por          uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  validada_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (estado <> 'validada' OR (validada_por IS NOT NULL AND validada_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS dosis_producto_validada_por_idx ON public.dosis_producto (validada_por);
DROP TRIGGER IF EXISTS dosis_producto_updated_at ON public.dosis_producto;
CREATE TRIGGER dosis_producto_updated_at BEFORE UPDATE ON public.dosis_producto
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
ALTER TABLE public.dosis_producto ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dosis_producto_select ON public.dosis_producto;
CREATE POLICY dosis_producto_select ON public.dosis_producto FOR SELECT TO authenticated
  USING (estado = 'validada' OR (SELECT public.dosis_valida(public.auth_employee_id())));
REVOKE ALL ON public.dosis_producto FROM anon;
COMMENT ON TABLE public.dosis_producto IS
  'Contenido de un producto para calcular la dosis en unidades: mg de la molécula de referencia por unidad y unidades por empaque. Validado por el médico consultante.';

-- Crear o corregir una regla (sólo el médico). `p_validar` la deja validada;
-- corregir una validada sin `p_validar` la vuelve a borrador.
CREATE OR REPLACE FUNCTION public.dosis_regla_guardar(
  p_id bigint, p_clave text, p_modo text, p_mg numeric, p_tomas_dia integer, p_dias integer,
  p_edad_min_meses integer DEFAULT NULL, p_edad_max_meses integer DEFAULT NULL,
  p_peso_min_kg numeric DEFAULT NULL, p_peso_max_kg numeric DEFAULT NULL,
  p_max_toma_mg numeric DEFAULT NULL, p_max_dia_mg numeric DEFAULT NULL,
  p_molecula_ref text DEFAULT NULL, p_notas text DEFAULT NULL, p_validar boolean DEFAULT false)
 RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id(); v_id bigint; v_clave text := upper(btrim(coalesce(p_clave, '')));
BEGIN
  IF NOT public.dosis_valida(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF length(v_clave) < 3 THEN RAISE EXCEPTION 'Elige el principio activo.'; END IF;
  IF p_modo = 'mg_kg' AND p_peso_min_kg IS NULL AND p_peso_max_kg IS NULL AND p_max_toma_mg IS NULL THEN
    RAISE EXCEPTION 'Una dosis por kilo necesita un tope por toma o un rango de peso.';
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.dosis_reglas (clave, molecula_ref, edad_min_meses, edad_max_meses, peso_min_kg, peso_max_kg,
                                     modo, mg, tomas_dia, dias, max_toma_mg, max_dia_mg, notas, estado,
                                     creada_por, validada_por, validada_at)
    VALUES (v_clave, nullif(upper(btrim(p_molecula_ref)), ''), p_edad_min_meses, p_edad_max_meses, p_peso_min_kg, p_peso_max_kg,
            p_modo, p_mg, p_tomas_dia, p_dias, p_max_toma_mg, p_max_dia_mg, nullif(btrim(p_notas), ''),
            CASE WHEN p_validar THEN 'validada' ELSE 'borrador' END, v_emp,
            CASE WHEN p_validar THEN v_emp END, CASE WHEN p_validar THEN now() END)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.dosis_reglas SET clave = v_clave, molecula_ref = nullif(upper(btrim(p_molecula_ref)), ''),
           edad_min_meses = p_edad_min_meses, edad_max_meses = p_edad_max_meses,
           peso_min_kg = p_peso_min_kg, peso_max_kg = p_peso_max_kg, modo = p_modo, mg = p_mg,
           tomas_dia = p_tomas_dia, dias = p_dias, max_toma_mg = p_max_toma_mg, max_dia_mg = p_max_dia_mg,
           notas = nullif(btrim(p_notas), ''),
           estado = CASE WHEN p_validar THEN 'validada' ELSE 'borrador' END,
           validada_por = CASE WHEN p_validar THEN v_emp END, validada_at = CASE WHEN p_validar THEN now() END
     WHERE id = p_id AND estado <> 'retirada'
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Esa regla no existe o está retirada.'; END IF;
  END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, CASE WHEN p_validar THEN 'DOSIS_REGLA_VALIDADA' ELSE 'DOSIS_REGLA_GUARDADA' END, v_id::text,
          jsonb_build_object('clave', v_clave, 'modo', p_modo, 'mg', p_mg, 'tomas_dia', p_tomas_dia, 'dias', p_dias), 'ADMIN_PANEL');
  RETURN v_id;
END $f$;

CREATE OR REPLACE FUNCTION public.dosis_regla_retirar(p_id bigint)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id();
BEGIN
  IF NOT public.dosis_valida(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  UPDATE public.dosis_reglas SET estado = 'retirada' WHERE id = p_id AND estado <> 'retirada';
  IF NOT FOUND THEN RAISE EXCEPTION 'Esa regla no existe o ya está retirada.'; END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'DOSIS_REGLA_RETIRADA', p_id::text, '{}'::jsonb, 'ADMIN_PANEL');
END $f$;

CREATE OR REPLACE FUNCTION public.dosis_producto_guardar(p_product integer, p_unidad text, p_mg_por_unidad numeric,
                                                         p_unidades_por_empaque numeric, p_validar boolean DEFAULT false)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE v_emp uuid := public.auth_employee_id();
BEGIN
  IF NOT public.dosis_valida(v_emp) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.dosis_producto (product_id, unidad, mg_por_unidad, unidades_por_empaque, estado, validada_por, validada_at)
  VALUES (p_product, p_unidad, p_mg_por_unidad, p_unidades_por_empaque,
          CASE WHEN p_validar THEN 'validada' ELSE 'borrador' END, CASE WHEN p_validar THEN v_emp END, CASE WHEN p_validar THEN now() END)
  ON CONFLICT (product_id) DO UPDATE SET unidad = EXCLUDED.unidad, mg_por_unidad = EXCLUDED.mg_por_unidad,
         unidades_por_empaque = EXCLUDED.unidades_por_empaque, estado = EXCLUDED.estado,
         validada_por = EXCLUDED.validada_por, validada_at = EXCLUDED.validada_at;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, CASE WHEN p_validar THEN 'DOSIS_PRODUCTO_VALIDADO' ELSE 'DOSIS_PRODUCTO_GUARDADO' END, p_product::text,
          jsonb_build_object('unidad', p_unidad, 'mg_por_unidad', p_mg_por_unidad, 'unidades_por_empaque', p_unidades_por_empaque), 'ADMIN_PANEL');
END $f$;

-- Las reglas de una clave (o todas). El médico ve borradores; los demás, sólo validadas.
CREATE OR REPLACE FUNCTION public.dosis_reglas_lista(p_clave text DEFAULT NULL)
 RETURNS json LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
  SELECT coalesce(json_agg(r ORDER BY r.clave, r.edad_min_meses NULLS FIRST, r.peso_min_kg NULLS FIRST, r.id), '[]'::json)
    FROM public.dosis_reglas r
   WHERE auth.uid() IS NOT NULL
     AND (p_clave IS NULL OR r.clave = upper(btrim(p_clave)))
     AND (r.estado = 'validada' OR (r.estado = 'borrador' AND public.dosis_valida(public.auth_employee_id())));
$f$;

-- El cálculo. Edad en meses, peso en kg (el que la regla pida). Nunca lanza
-- por falta de datos: devuelve `calcula: false` y el motivo.
CREATE OR REPLACE FUNCTION public.dosis_calcular(p_product integer, p_edad_meses integer DEFAULT NULL, p_peso_kg numeric DEFAULT NULL)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path = public, extensions AS $f$
DECLARE
  v_clave text; v_n int; r public.dosis_reglas; c public.dosis_producto;
  v_toma numeric; v_tope boolean := false; v_ut numeric; v_ut_r numeric; v_total numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  v_clave := public.principio_clave(p_product);
  IF v_clave IS NULL THEN RETURN json_build_object('calcula', false, 'motivo', 'El producto no tiene principio activo.'); END IF;
  SELECT count(*) INTO v_n FROM public.dosis_reglas WHERE clave = v_clave AND estado = 'validada';
  IF v_n = 0 THEN RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Sin regla validada por el médico para este principio activo.'); END IF;
  IF p_edad_meses IS NULL AND EXISTS (SELECT 1 FROM public.dosis_reglas WHERE clave = v_clave AND estado = 'validada'
                                        AND (edad_min_meses IS NOT NULL OR edad_max_meses IS NOT NULL)) THEN
    RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Falta la edad.');
  END IF;
  IF p_peso_kg IS NULL AND EXISTS (SELECT 1 FROM public.dosis_reglas WHERE clave = v_clave AND estado = 'validada'
                                     AND (modo = 'mg_kg' OR peso_min_kg IS NOT NULL OR peso_max_kg IS NOT NULL)) THEN
    RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Falta el peso.');
  END IF;
  SELECT count(*) INTO v_n FROM public.dosis_reglas
   WHERE clave = v_clave AND estado = 'validada'
     AND (edad_min_meses IS NULL OR p_edad_meses >= edad_min_meses) AND (edad_max_meses IS NULL OR p_edad_meses <= edad_max_meses)
     AND (peso_min_kg IS NULL OR p_peso_kg >= peso_min_kg) AND (peso_max_kg IS NULL OR p_peso_kg <= peso_max_kg);
  IF v_n = 0 THEN RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Ninguna regla validada cubre esa edad y ese peso.'); END IF;
  IF v_n > 1 THEN RETURN json_build_object('calcula', false, 'principio', v_clave, 'motivo', 'Hay más de una regla para esa edad y ese peso: el médico tiene que revisarlas.'); END IF;
  SELECT * INTO r FROM public.dosis_reglas
   WHERE clave = v_clave AND estado = 'validada'
     AND (edad_min_meses IS NULL OR p_edad_meses >= edad_min_meses) AND (edad_max_meses IS NULL OR p_edad_meses <= edad_max_meses)
     AND (peso_min_kg IS NULL OR p_peso_kg >= peso_min_kg) AND (peso_max_kg IS NULL OR p_peso_kg <= peso_max_kg);

  v_toma := CASE r.modo WHEN 'mg_kg' THEN r.mg * p_peso_kg ELSE r.mg END;
  IF r.max_toma_mg IS NOT NULL AND v_toma > r.max_toma_mg THEN v_toma := r.max_toma_mg; v_tope := true; END IF;
  IF r.max_dia_mg IS NOT NULL AND v_toma * r.tomas_dia > r.max_dia_mg THEN v_toma := r.max_dia_mg / r.tomas_dia; v_tope := true; END IF;

  SELECT * INTO c FROM public.dosis_producto WHERE product_id = p_product AND estado = 'validada';
  IF c.product_id IS NOT NULL THEN
    v_ut := v_toma / c.mg_por_unidad;
    -- Se redondea HACIA ABAJO a la media unidad (0.5 ml, media tableta): nunca más de lo calculado.
    v_ut_r := floor(v_ut * 2) / 2;
    IF v_ut_r = 0 THEN v_ut_r := NULL; END IF;
    v_total := CASE WHEN r.dias IS NOT NULL AND v_ut_r IS NOT NULL THEN v_ut_r * r.tomas_dia * r.dias END;
  END IF;

  RETURN json_build_object(
    'calcula', true, 'principio', v_clave, 'regla_id', r.id, 'molecula_ref', r.molecula_ref,
    'mg_toma', round(v_toma, 2), 'tomas_dia', r.tomas_dia, 'cada_horas', round(24.0 / r.tomas_dia, 1),
    'mg_dia', round(v_toma * r.tomas_dia, 2), 'dias', r.dias, 'con_tope', v_tope, 'notas', r.notas,
    'unidad', c.unidad, 'unidades_toma_exactas', round(v_ut, 3), 'unidades_toma', v_ut_r,
    'unidades_tratamiento', v_total,
    'empaques', CASE WHEN v_total IS NOT NULL THEN ceil(v_total / c.unidades_por_empaque) END,
    'motivo', CASE WHEN c.product_id IS NULL THEN 'Falta el contenido del producto validado: la dosis va sólo en mg.'
                   WHEN v_ut_r IS NULL THEN 'La dosis es menor que media unidad de este producto: consulta al médico.'
                   WHEN r.dias IS NULL THEN 'La regla no fija días de tratamiento.' END);
END $f$;

REVOKE EXECUTE ON FUNCTION public.dosis_valida(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_regla_guardar(bigint, text, text, numeric, integer, integer, integer, integer, numeric, numeric, numeric, numeric, text, text, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_regla_retirar(bigint) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_producto_guardar(integer, text, numeric, numeric, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_reglas_lista(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.dosis_calcular(integer, integer, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dosis_valida(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_regla_guardar(bigint, text, text, numeric, integer, integer, integer, integer, numeric, numeric, numeric, numeric, text, text, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_regla_retirar(bigint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_producto_guardar(integer, text, numeric, numeric, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_reglas_lista(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dosis_calcular(integer, integer, numeric) TO authenticated, service_role;
