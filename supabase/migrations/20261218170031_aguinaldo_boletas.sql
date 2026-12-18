-- Aguinaldo: las boletas firmadas, para mostrarlas en una inspección.
--
-- El aguinaldo NO se calcula en el portal: se pagó con otro sistema. Aquí se
-- guarda la boleta firmada de cada persona —una por persona y año— con lo que
-- se leyó de ella, y se agrega al expediente de la persona.
--
-- · Quién (decisión del usuario, 2026-12-18: «solo talento y supervisor, y
--   consultar admin (todos) y jefe / subjefe los de su sucursal»), resuelto UNA
--   vez en `aguinaldo_alcance()`:
--     cargar/reemplazar → `payroll` can_edit (hoy Talento Humano y Supervisor/a
--                         de Ventas; nadie recibe Nómina por esto);
--     consultar todas   → los cuatro cargos admin (2, 3, 11, 13) y quien carga;
--     consultar su sala → Jefe/a y Subjefe/a de Sala (19, 20): sólo las boletas
--                         de empleados de SU sucursal; sin sucursal, nada.
--   Cargo principal o secundario. La tabla no tiene policy de escritura ni de
--   DELETE: se escribe sólo por `guardar_boleta_aguinaldo` (DEFINER), corregir
--   es reemplazar, y lo reemplazado se queda con `reemplazado_el`.
-- · El archivo: una policy de lectura propia en `documents` abre SÓLO el
--   archivo de una boleta que esa persona puede consultar. Un jefe abre la
--   boleta de su gente sin ganar el resto del expediente.
-- · El archivo vive en el bucket privado del expediente (`documents`, ruta
--   `employees/<employee_id>/…`), que ya tiene sus policies. Se guarda la URL
--   formato-public, nunca una firmada, y la función exige que apunte a la
--   carpeta de ESA persona: una boleta no se cuelga del expediente de otro.
-- jsonb-agg: `guardar_boleta_aguinaldo` reescribe `employees.employee_documents`,
--   que ES jsonb: un arreglo de los documentos de UNA persona (decenas, no miles).
SET lock_timeout = '5s';

CREATE TABLE public.aguinaldo_pagos (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  anio            smallint NOT NULL CHECK (anio BETWEEN 2020 AND 2100),
  employee_id     uuid NOT NULL REFERENCES public.employees(id),
  monto           numeric(12,2) NOT NULL CHECK (monto > 0),
  fecha_pago      date,
  periodo_desde   date,
  periodo_hasta   date,
  archivo         text NOT NULL,
  datos_leidos    jsonb,
  creado_por      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  reemplazado_el  timestamptz,
  reemplazado_por uuid,
  CHECK (periodo_desde IS NULL OR periodo_hasta IS NULL OR periodo_desde <= periodo_hasta)
);
COMMENT ON TABLE public.aguinaldo_pagos IS
  'Boletas de aguinaldo firmadas: una vigente por persona y año (reemplazado_el NULL). Lo reemplazado se conserva.';

CREATE UNIQUE INDEX aguinaldo_pagos_vigente_uq ON public.aguinaldo_pagos (anio, employee_id) WHERE reemplazado_el IS NULL;
CREATE INDEX aguinaldo_pagos_employee_idx ON public.aguinaldo_pagos (employee_id);

-- ── Quién puede qué, en un solo sitio ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.aguinaldo_alcance(OUT puede_cargar boolean, OUT ve_todas boolean, OUT sala bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_roles int[] := ARRAY[public.auth_employee_role_id(), public.auth_employee_secondary_role_id()];
BEGIN
  IF NOT coalesce(public.auth_no_bloqueado(), false) OR public.auth_employee_id() IS NULL THEN
    puede_cargar := false; ve_todas := false; sala := NULL; RETURN;
  END IF;
  puede_cargar := coalesce(public.auth_can_edit_any(ARRAY['payroll']), false);
  ve_todas := puede_cargar OR v_roles && ARRAY[2, 3, 11, 13];
  sala := CASE WHEN NOT ve_todas AND v_roles && ARRAY[19, 20] THEN public.auth_employee_branch_id() END;
END $function$;

-- ¿Puede consultar la boleta de ESTA persona?
CREATE OR REPLACE FUNCTION public.aguinaldo_puede_ver(p_employee uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT a.ve_todas OR (a.sala IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.employees e WHERE e.id = p_employee AND e.branch_id = a.sala))
    FROM public.aguinaldo_alcance() a;
$function$;

-- ¿Este objeto del bucket es el archivo de una boleta que puede consultar?
-- Vigente o reemplazada: las dos son la boleta de esa persona.
CREATE OR REPLACE FUNCTION public.aguinaldo_puede_ver_archivo(p_objeto text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.aguinaldo_pagos p
     WHERE p.employee_id::text = split_part(p_objeto, '/', 2)
       AND split_part(p.archivo, '/storage/v1/object/public/documents/', 2) = p_objeto
       AND public.aguinaldo_puede_ver(p.employee_id));
$function$;

ALTER TABLE public.aguinaldo_pagos ENABLE ROW LEVEL SECURITY;
CREATE POLICY bloqueo_global ON public.aguinaldo_pagos AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));
CREATE POLICY aguinaldo_pagos_select ON public.aguinaldo_pagos FOR SELECT TO authenticated
  USING ((SELECT a.ve_todas FROM public.aguinaldo_alcance() a) OR public.aguinaldo_puede_ver(employee_id));

CREATE POLICY documents_select_boleta_aguinaldo ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'documents' AND name LIKE 'employees/%/aguinaldo-%'
         AND public.aguinaldo_puede_ver_archivo(name));
REVOKE ALL ON public.aguinaldo_pagos FROM anon;
GRANT SELECT ON public.aguinaldo_pagos TO authenticated;

-- ── Emparejar el nombre leído con una persona ──────────────────────────────
-- Por DUI si la boleta lo trae (certeza 1); si no, por palabras del nombre con
-- `nombre_normalizado` y una letra de tolerancia en palabras de 5 o más. La
-- certeza es el coeficiente de Dice entre las palabras de los dos nombres.
-- Lo usa `leer-boleta-aguinaldo` (servidor) y quien carga.
CREATE OR REPLACE FUNCTION public.emparejar_boleta_aguinaldo(p_nombre text, p_dui text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_dui  text := nullif(regexp_replace(coalesce(p_dui, ''), '[^0-9]', '', 'g'), '');
  v_leid text[];
  v_res  json;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role'
     AND NOT coalesce((SELECT a.puede_cargar FROM public.aguinaldo_alcance() a), false) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(array_agg(DISTINCT w), '{}') INTO v_leid
    FROM unnest(string_to_array(public.nombre_normalizado(p_nombre), ' ')) w
   WHERE length(w) >= 2 AND w NOT IN ('DE', 'DEL', 'LA', 'LAS', 'LOS', 'Y', 'VDA');

  WITH e AS (
    SELECT e.id, e.nombre_corto, e.code, e.branch_id, e.status = 'ACTIVO' activo,
           coalesce(nullif(btrim(concat_ws(' ', e.first_names, e.last_names)), ''), e.name) completo,
           regexp_replace(coalesce(e.dui, ''), '[^0-9]', '', 'g') dui,
           (SELECT coalesce(array_agg(DISTINCT w), '{}')
              FROM unnest(string_to_array(public.nombre_normalizado(
                     coalesce(nullif(btrim(concat_ws(' ', e.first_names, e.last_names)), ''), e.name)), ' ')) w
             WHERE length(w) >= 2 AND w NOT IN ('DE', 'DEL', 'LA', 'LAS', 'LOS', 'Y', 'VDA')) pal
      FROM public.employees e
     WHERE e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado'
  ), m AS (
    SELECT e.*,
           (SELECT count(*) FROM unnest(v_leid) l
             WHERE EXISTS (SELECT 1 FROM unnest(e.pal) p
                            WHERE p = l OR (length(l) >= 5 AND length(p) >= 5
                                            AND public.busqueda_distancia(l, p) <= 1))) aciertos,
           (v_dui IS NOT NULL AND length(v_dui) = 9 AND e.dui = v_dui) por_dui
      FROM e
  ), s AS (
    SELECT m.*,
           CASE WHEN m.por_dui THEN 1.0
                WHEN cardinality(v_leid) = 0 OR cardinality(m.pal) = 0 THEN 0
                ELSE round(2.0 * m.aciertos / (cardinality(v_leid) + cardinality(m.pal)), 3) END certeza,
           -- Todas las palabras leídas están en su nombre (la boleta puede
           -- traer sólo nombre y apellido).
           (cardinality(v_leid) >= 2 AND m.aciertos = cardinality(v_leid)) cubre
      FROM m
  ), top AS (
    SELECT * FROM s WHERE certeza >= 0.4 OR cubre OR por_dui ORDER BY por_dui DESC, certeza DESC, activo DESC, completo LIMIT 5
  )
  -- Claro: por DUI; o el primero pasa 0.75 y le saca 0.25 al segundo; o es el
  -- ÚNICO que tiene todas las palabras leídas. Si no, elige la persona.
  SELECT json_build_object(
    'claro', coalesce((SELECT t1.por_dui
                              OR (t1.certeza >= 0.75 AND t1.certeza - coalesce(t2.certeza, 0) >= 0.25)
                              OR (t1.cubre AND (SELECT count(*) FROM s WHERE s.cubre) = 1)
                         FROM (SELECT * FROM top ORDER BY por_dui DESC, certeza DESC, activo DESC, completo LIMIT 1) t1
                         LEFT JOIN LATERAL (SELECT certeza FROM top ORDER BY por_dui DESC, certeza DESC, activo DESC, completo OFFSET 1 LIMIT 1) t2 ON true),
                      false),
    'candidatos', (SELECT coalesce(json_agg(json_build_object(
                      'employee_id', t.id, 'nombre', t.completo, 'nombre_corto', t.nombre_corto, 'codigo', t.code,
                      'branch_id', t.branch_id, 'activo', t.activo, 'parecido', t.certeza,
                      'por', CASE WHEN t.por_dui THEN 'dui' ELSE 'nombre' END)
                    ORDER BY t.por_dui DESC, t.certeza DESC, t.activo DESC, t.completo), '[]'::json) FROM top t))
    INTO v_res;
  RETURN v_res;
END $function$;

-- ── Guardar una boleta ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guardar_boleta_aguinaldo(
  p_anio integer, p_employee uuid, p_monto numeric, p_fecha_pago date,
  p_desde date, p_hasta date, p_archivo_url text,
  p_reemplazar boolean DEFAULT false, p_datos_leidos jsonb DEFAULT NULL, p_nombre_archivo text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo      uuid := public.auth_employee_id();
  v_yo_nom  text;
  v_actual  public.aguinaldo_pagos;
  v_nuevo   public.aguinaldo_pagos;
  v_cat     text := 'BOLETA_AGUINALDO_' || p_anio;
  v_docs    jsonb;
  v_prev    jsonb;
  v_hist    jsonb;
  v_hoy     text := to_char(now() AT TIME ZONE 'America/El_Salvador', 'YYYY-MM-DD');
BEGIN
  IF NOT coalesce((SELECT a.puede_cargar FROM public.aguinaldo_alcance() a), false) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_anio IS NULL OR p_employee IS NULL OR p_monto IS NULL OR p_monto <= 0 OR nullif(btrim(p_archivo_url), '') IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'FALTAN_DATOS');
  END IF;
  -- La URL formato-public del bucket del expediente, en la carpeta de ESA persona.
  IF p_archivo_url !~ ('/storage/v1/object/public/documents/employees/' || p_employee::text || '/[^/]+$') THEN
    RETURN json_build_object('ok', false, 'error', 'ARCHIVO_INVALIDO');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = p_employee) THEN
    RETURN json_build_object('ok', false, 'error', 'EMPLEADO_NO_EXISTE');
  END IF;

  -- Una a la vez por persona y año: dos pestañas no se pisan.
  PERFORM pg_advisory_xact_lock(hashtextextended('aguinaldo:' || p_anio || ':' || p_employee, 0));

  SELECT * INTO v_actual FROM public.aguinaldo_pagos
   WHERE anio = p_anio AND employee_id = p_employee AND reemplazado_el IS NULL;
  IF FOUND AND NOT coalesce(p_reemplazar, false) THEN
    RETURN json_build_object('ok', false, 'ya_tenia', true, 'actual', json_build_object(
      'monto', v_actual.monto, 'fecha_pago', v_actual.fecha_pago, 'archivo_url', v_actual.archivo,
      'subido_el', v_actual.created_at));
  END IF;
  IF FOUND THEN
    UPDATE public.aguinaldo_pagos SET reemplazado_el = now(), reemplazado_por = v_yo WHERE id = v_actual.id;
  END IF;

  INSERT INTO public.aguinaldo_pagos (anio, employee_id, monto, fecha_pago, periodo_desde, periodo_hasta,
                                      archivo, datos_leidos, creado_por)
  VALUES (p_anio, p_employee, round(p_monto, 2), p_fecha_pago, p_desde, p_hasta, p_archivo_url, p_datos_leidos, v_yo)
  RETURNING * INTO v_nuevo;

  -- El expediente: la misma forma que `documentoReemplazado` (portal y app).
  SELECT nombre_corto INTO v_yo_nom FROM public.employees WHERE id = v_yo;
  SELECT coalesce(employee_documents, '[]'::jsonb) INTO v_docs FROM public.employees WHERE id = p_employee FOR UPDATE;
  SELECT d INTO v_prev FROM jsonb_array_elements(v_docs) d WHERE d->>'category' = v_cat LIMIT 1;
  v_hist := coalesce(v_prev->'historial', '[]'::jsonb);
  IF v_prev IS NOT NULL AND v_prev->>'url' IS DISTINCT FROM p_archivo_url AND v_prev->>'url' IS NOT NULL THEN
    v_hist := (SELECT coalesce(jsonb_agg(h ORDER BY o), '[]'::jsonb) FROM (
                 SELECT h, o FROM jsonb_array_elements(
                   jsonb_build_array(jsonb_build_object('reemplazado_el', v_hoy, 'por', coalesce(v_yo_nom, ''),
                                                        'url', v_prev->>'url', 'file_name', coalesce(v_prev->>'file_name', ''),
                                                        'subido_por', coalesce(v_prev->>'subido_por', ''),
                                                        'subido_el', coalesce(v_prev->>'subido_el', '')))
                   || v_hist) WITH ORDINALITY x(h, o) ORDER BY o LIMIT 10) y);
  END IF;
  v_docs := (SELECT coalesce(jsonb_agg(d), '[]'::jsonb) FROM jsonb_array_elements(v_docs) d WHERE d->>'category' IS DISTINCT FROM v_cat)
            || jsonb_build_array(jsonb_build_object(
                 'category', v_cat, 'title', 'Boleta de aguinaldo ' || p_anio,
                 'url', p_archivo_url, 'file_name', coalesce(p_nombre_archivo, ''),
                 'issue_date', coalesce(p_fecha_pago::text, ''), 'expiry_date', '',
                 'subido_por', coalesce(v_yo_nom, ''), 'subido_por_id', v_yo, 'subido_el', v_hoy,
                 'historial', v_hist));
  UPDATE public.employees SET employee_documents = v_docs WHERE id = p_employee;

  RETURN json_build_object('ok', true, 'ya_tenia', v_actual.id IS NOT NULL, 'id', v_nuevo.id);
END $function$;

-- ── La lista para la inspección ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.boletas_aguinaldo(p_anio integer)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_cargar boolean; v_todas boolean; v_sala bigint;
BEGIN
  SELECT a.puede_cargar, a.ve_todas, a.sala INTO v_cargar, v_todas, v_sala FROM public.aguinaldo_alcance() a;
  IF NOT (v_todas OR v_sala IS NOT NULL) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN json_build_object(
    'anio', p_anio,
    'puede_cargar', v_cargar,
    'alcance', CASE WHEN v_todas THEN 'red' ELSE 'sucursal' END,
    'branch_id', CASE WHEN v_todas THEN NULL ELSE v_sala END,
    'filas', (SELECT coalesce(json_agg(json_build_object(
                'id', a.id, 'employee_id', a.employee_id, 'nombre_corto', e.nombre_corto, 'codigo', e.code,
                'branch_id', e.branch_id, 'sucursal', b.name, 'activo', e.status = 'ACTIVO',
                'monto', a.monto, 'fecha_pago', a.fecha_pago, 'periodo_desde', a.periodo_desde, 'periodo_hasta', a.periodo_hasta,
                'archivo_url', a.archivo, 'subido_por', a.creado_por, 'subido_por_nombre', s.nombre_corto, 'subido_el', a.created_at,
                'reemplazos', (SELECT count(*) FROM public.aguinaldo_pagos r
                                WHERE r.anio = a.anio AND r.employee_id = a.employee_id AND r.reemplazado_el IS NOT NULL))
              ORDER BY b.name NULLS LAST, e.nombre_corto), '[]'::json)
                FROM public.aguinaldo_pagos a
                JOIN public.employees e ON e.id = a.employee_id
                LEFT JOIN public.branches b ON b.id = e.branch_id
                LEFT JOIN public.employees s ON s.id = a.creado_por
               WHERE a.anio = p_anio AND a.reemplazado_el IS NULL
                 AND (v_todas OR e.branch_id = v_sala)),
    'total', (SELECT coalesce(sum(a.monto), 0) FROM public.aguinaldo_pagos a JOIN public.employees e ON e.id = a.employee_id
               WHERE a.anio = p_anio AND a.reemplazado_el IS NULL AND (v_todas OR e.branch_id = v_sala)),
    -- En planilla y activos: el criterio de `soloPersonalEnPlanilla`, más ACTIVO.
    'activos', (SELECT coalesce(json_agg(e.id ORDER BY e.nombre_corto), '[]'::json)
                  FROM public.employees e
                 WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
                   AND (v_todas OR e.branch_id = v_sala)));
END $function$;

REVOKE EXECUTE ON FUNCTION public.aguinaldo_alcance(), public.aguinaldo_puede_ver(uuid), public.aguinaldo_puede_ver_archivo(text),
  public.emparejar_boleta_aguinaldo(text, text),
  public.guardar_boleta_aguinaldo(integer, uuid, numeric, date, date, date, text, boolean, jsonb, text),
  public.boletas_aguinaldo(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aguinaldo_alcance(), public.aguinaldo_puede_ver(uuid), public.aguinaldo_puede_ver_archivo(text),
  public.emparejar_boleta_aguinaldo(text, text),
  public.guardar_boleta_aguinaldo(integer, uuid, numeric, date, date, date, text, boolean, jsonb, text),
  public.boletas_aguinaldo(integer) TO authenticated, service_role;
