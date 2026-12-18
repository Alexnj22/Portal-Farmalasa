-- Aguinaldo: ajustes de Revisión sobre 20261218170031_aguinaldo_boletas, y el
-- permiso propio «Aguinaldo».
--
-- 1. El alcance sale del módulo `aguinaldo` de role_permissions, no de ids de
--    cargo escritos en la función (decisión del usuario, 2026-12-18: «si» a
--    crear el permiso). Las filas reproducen lo que ya había decidido —«solo
--    talento y supervisor, y consultar admin (todos) y jefe / subjefe los de su
--    sucursal»—:
--      Talento Humano (11), Supervisor/a de Ventas (13): ver y cargar, ALL;
--      Gerente General (2), Administrador (3):            ver, ALL;
--      Jefe/a (19) y Subjefe/a (20) de Sala:               ver, BRANCH.
--    QA (33) y toda cuenta de pruebas quedan fuera, aunque el disparador de
--    role_permissions les dé el módulo: con `payroll` can_edit QA podía cargar
--    y ver todo.
--    `scope` dice el alcance: ALL = toda la red; BRANCH = las boletas de
--    empleados de SU sucursal (sin sucursal, nada); MINE = nada.
-- 2. El archivo tiene nombre fijo: `aguinaldo-<año>-<employee_id>[-<n>].<ext>`,
--    sin caracteres que haya que codificar en la URL, en la carpeta de la
--    persona y en un host de Supabase: el nombre del objeto y la URL guardada
--    se comparan sin decodificar.
-- 3. La policy de la tabla deja de evaluar una función por fila: el conjunto de
--    personas visibles sale una vez (`aguinaldo_empleados_visibles`) y se
--    compara con `IN (SELECT …)`.
-- 4. `emparejar_boleta_aguinaldo` ya no tiene camino de service_role: la edge
--    function la llama con la sesión de quien carga.
-- jsonb-agg: `guardar_boleta_aguinaldo` reescribe `employees.employee_documents`,
--   que ES jsonb: un arreglo de los documentos de UNA persona (decenas, no miles).
SET lock_timeout = '5s';

INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve, scope)
SELECT r.id, 'aguinaldo', true, v.edita, false, v.scope
  FROM (VALUES (11, true, 'ALL'), (13, true, 'ALL'), (2, false, 'ALL'), (3, false, 'ALL'),
               (19, false, 'BRANCH'), (20, false, 'BRANCH')) v(rol, edita, scope)
  JOIN public.roles r ON r.id = v.rol
ON CONFLICT (role_id, module_key) DO UPDATE
   SET can_view = EXCLUDED.can_view, can_edit = EXCLUDED.can_edit, scope = EXCLUDED.scope, updated_at = now();
-- La fila que el disparador acaba de darle a las cuentas de pruebas no vale
-- (ver `aguinaldo_alcance`): se quita para que Permisos no muestre lo que no hay.
DELETE FROM public.role_permissions rp USING public.roles r
 WHERE rp.module_key = 'aguinaldo' AND r.id = rp.role_id AND r.es_cuenta_de_pruebas;

CREATE OR REPLACE FUNCTION public.aguinaldo_alcance(OUT puede_cargar boolean, OUT ve_todas boolean, OUT sala bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_ver   boolean;
  v_scope text;
BEGIN
  puede_cargar := false; ve_todas := false; sala := NULL;
  IF NOT coalesce(public.auth_no_bloqueado(), false) OR public.auth_employee_id() IS NULL THEN RETURN; END IF;
  -- Las cuentas de pruebas reciben TODO módulo nuevo con editar y ALL
  -- (`trg_dar_todo_a_las_cuentas_de_pruebas`). Aquí no: el usuario dijo quién
  -- ve las boletas, y una cuenta de pruebas con ficha activa no está en la lista.
  IF EXISTS (SELECT 1 FROM public.roles r
              WHERE r.id IN (public.auth_employee_role_id(), public.auth_employee_secondary_role_id())
                AND r.es_cuenta_de_pruebas) THEN RETURN; END IF;
  puede_cargar := coalesce(public.auth_has_module_permission('aguinaldo', 'can_edit'), false);
  v_ver := puede_cargar OR coalesce(public.auth_has_module_permission('aguinaldo', 'can_view'), false);
  IF NOT v_ver THEN RETURN; END IF;
  v_scope := public.auth_module_scope('aguinaldo');
  ve_todas := v_scope = 'ALL';
  sala := CASE WHEN v_scope = 'BRANCH' THEN public.auth_employee_branch_id() END;
END $function$;

-- Las personas cuyas boletas puede consultar quien llama (todas, o las de su
-- sucursal). Una vez por consulta, no una por fila.
CREATE OR REPLACE FUNCTION public.aguinaldo_empleados_visibles()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT e.id FROM public.employees e, public.aguinaldo_alcance() a
   WHERE a.ve_todas OR (a.sala IS NOT NULL AND e.branch_id = a.sala);
$function$;

DROP POLICY aguinaldo_pagos_select ON public.aguinaldo_pagos;
CREATE POLICY aguinaldo_pagos_select ON public.aguinaldo_pagos FOR SELECT TO authenticated
  USING (employee_id IN (SELECT public.aguinaldo_empleados_visibles()));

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
  IF NOT coalesce((SELECT a.puede_cargar FROM public.aguinaldo_alcance() a), false) THEN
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

-- ── Guardar: el archivo con host y nombre fijos ──────────────────────────────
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
  -- Cargar, y sólo para alguien dentro de su alcance.
  IF NOT coalesce((SELECT a.puede_cargar FROM public.aguinaldo_alcance() a), false)
     OR NOT coalesce(public.aguinaldo_puede_ver(p_employee), false) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_anio IS NULL OR p_employee IS NULL OR p_monto IS NULL OR p_monto <= 0 OR nullif(btrim(p_archivo_url), '') IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'FALTAN_DATOS');
  END IF;
  -- La URL formato-public del bucket del expediente, en un host de Supabase, en
  -- la carpeta de ESA persona y con el nombre fijo de la boleta.
  IF p_archivo_url !~ ('^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/documents/employees/'
                       || p_employee::text || '/aguinaldo-' || p_anio || '-' || p_employee::text
                       || '(-[0-9]+)?\.(pdf|jpg|jpeg|png|webp)$') THEN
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

REVOKE EXECUTE ON FUNCTION public.aguinaldo_empleados_visibles() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aguinaldo_empleados_visibles() TO authenticated, service_role;
