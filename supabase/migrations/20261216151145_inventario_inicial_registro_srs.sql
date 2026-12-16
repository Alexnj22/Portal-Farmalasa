SET lock_timeout = '5s';

-- Inventario inicial: lo que dijo la SRS al buscar el producto (2026-12-16).
-- Opcional. Sin `srs_resultado` = nunca se consultó; 'no_aparece' = se buscó y no está.
-- Queda en la línea, que conserva su producto al resolverla. No se copia a
-- `srs_mercado_productos`: esa tabla es la de la entrega a la SRS, exige otro
-- código y sus propuestas automáticas la pisarían.
ALTER TABLE public.inventario_inicial_lineas
  ADD COLUMN IF NOT EXISTS srs_resultado text,
  ADD COLUMN IF NOT EXISTS srs_registro text,
  ADD COLUMN IF NOT EXISTS srs_nombre text,
  ADD COLUMN IF NOT EXISTS srs_consultado_at timestamptz,
  ADD COLUMN IF NOT EXISTS srs_consultado_por uuid;
ALTER TABLE public.inventario_inicial_lineas DROP CONSTRAINT IF EXISTS inventario_inicial_lineas_srs_check;
ALTER TABLE public.inventario_inicial_lineas ADD CONSTRAINT inventario_inicial_lineas_srs_check CHECK (
  CASE WHEN srs_resultado IS NULL THEN num_nonnulls(srs_registro, srs_nombre, srs_consultado_at) = 0
       ELSE srs_resultado IN ('activo', 'inactivo', 'no_aparece') AND srs_consultado_at IS NOT NULL
            AND (srs_registro IS NULL) = (srs_resultado = 'no_aparece') END);

-- {resultado, registro, nombre, consultado_at} → lo mismo, limpio; null = sin consulta.
CREATE OR REPLACE FUNCTION public.inventario_inicial_srs_leer(p_srs jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_res text; v_reg text; v_at timestamptz;
BEGIN
  IF p_srs IS NULL OR jsonb_typeof(p_srs) = 'null' THEN RETURN NULL; END IF;
  v_res := p_srs->>'resultado';
  v_reg := nullif(upper(btrim(p_srs->>'registro')), '');
  IF v_res IS NULL OR v_res NOT IN ('activo', 'inactivo', 'no_aparece') OR (v_reg IS NULL) <> (v_res = 'no_aparece') THEN
    RAISE EXCEPTION 'SRS_NO_VALIDO'; END IF;
  -- Lo anotado sin conexión trae su hora; una hora futura no se cree.
  v_at := least(coalesce(nullif(p_srs->>'consultado_at', '')::timestamptz, now()), now());
  RETURN jsonb_build_object('resultado', v_res, 'registro', v_reg, 'consultado_at', v_at,
                            'nombre', CASE WHEN v_reg IS NOT NULL THEN nullif(btrim(p_srs->>'nombre'), '') END);
END $function$;

-- Un parámetro más, opcional: quien no lo manda sigue igual. Se borra la firma
-- anterior para que no queden dos.
DROP FUNCTION IF EXISTS public.inventario_inicial_anotar(bigint, uuid, text, integer, text, text, integer, text, date, integer, numeric);
CREATE OR REPLACE FUNCTION public.inventario_inicial_anotar(p_id bigint, p_clave uuid, p_codigo text, p_product_id integer, p_descripcion text, p_presentacion text, p_factor integer, p_lote text, p_vence date, p_cantidad integer, p_vineta numeric DEFAULT NULL::numeric, p_srs jsonb DEFAULT NULL::jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_id bigint; v_estado text; v_reg boolean; v_per boolean; v_lote text := nullif(upper(btrim(p_lote)), '');
  v_srs jsonb := inventario_inicial_srs_leer(p_srs);
BEGIN
  IF NOT (inventario_inicial_dirige() OR p_id IN (SELECT inventario_inicial_mios())) THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT id INTO v_id FROM inventario_inicial_lineas WHERE clave = p_clave AND inventario_id = p_id;
  IF FOUND THEN RETURN v_id; END IF;
  SELECT estado INTO v_estado FROM inventario_inicial WHERE id = p_id FOR KEY SHARE;
  IF v_estado IS DISTINCT FROM 'ABIERTO' THEN RAISE EXCEPTION 'INVENTARIO_CERRADO'; END IF;
  IF p_vence IS NOT NULL AND (p_vence < DATE '2015-01-01' OR p_vence > current_date + interval '15 years') THEN
    RAISE EXCEPTION 'VENCE_FUERA_DE_RANGO'; END IF;
  IF p_vineta < 0 THEN RAISE EXCEPTION 'VINETA_NO_VALIDA'; END IF;
  IF p_product_id IS NOT NULL THEN
    SELECT coalesce(regulado, false), coalesce(perecedero, false) INTO v_reg, v_per FROM products WHERE id = p_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'PRODUCTO_NO_ENCONTRADO'; END IF;
    IF nullif(btrim(p_presentacion), '') IS NULL THEN RAISE EXCEPTION 'PRESENTACION_REQUERIDA'; END IF;
    IF v_reg AND (v_lote IS NULL OR conteo_lote_es_generico(v_lote)) THEN RAISE EXCEPTION 'LOTE_REQUERIDO'; END IF;
    IF (v_reg OR v_per) AND p_vence IS NULL THEN RAISE EXCEPTION 'VENCE_REQUERIDO'; END IF;
  END IF;
  INSERT INTO inventario_inicial_lineas (inventario_id, clave, codigo, product_id, descripcion, presentacion, factor, lote, vence, cantidad, contado_por, vineta,
                                         srs_resultado, srs_registro, srs_nombre, srs_consultado_at, srs_consultado_por)
  VALUES (p_id, p_clave, nullif(btrim(p_codigo), ''), p_product_id, nullif(btrim(p_descripcion), ''),
          nullif(btrim(p_presentacion), ''), coalesce(p_factor, 1), v_lote, p_vence, p_cantidad, auth_employee_id(), nullif(p_vineta, 0),
          v_srs->>'resultado', v_srs->>'registro', v_srs->>'nombre', (v_srs->>'consultado_at')::timestamptz,
          CASE WHEN v_srs IS NOT NULL THEN auth_employee_id() END)
  ON CONFLICT (clave) DO NOTHING RETURNING id INTO v_id;
  RETURN v_id;
END $function$;

-- Agregarla, cambiarla o quitarla (null) después. Alcanza a las líneas del
-- mismo código que decían lo mismo que ésta.
CREATE OR REPLACE FUNCTION public.inventario_inicial_poner_srs(p_linea bigint, p_srs jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE n int; v_l inventario_inicial_lineas; v_srs jsonb := inventario_inicial_srs_leer(p_srs); v_dirige boolean := inventario_inicial_dirige();
BEGIN
  SELECT l.* INTO v_l FROM inventario_inicial_lineas l JOIN inventario_inicial i ON i.id = l.inventario_id
   WHERE l.id = p_linea AND l.anulada_at IS NULL AND i.estado = 'ABIERTO'
     AND (v_dirige OR (l.contado_por = auth_employee_id() AND i.id IN (SELECT inventario_inicial_mios())))
     FOR UPDATE OF l FOR KEY SHARE OF i;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINEA_NO_SE_PUEDE_CAMBIAR'; END IF;
  UPDATE inventario_inicial_lineas l
  SET srs_resultado = v_srs->>'resultado', srs_registro = v_srs->>'registro', srs_nombre = v_srs->>'nombre',
      srs_consultado_at = (v_srs->>'consultado_at')::timestamptz,
      srs_consultado_por = CASE WHEN v_srs IS NOT NULL THEN auth_employee_id() END, updated_at = now()
  WHERE l.inventario_id = v_l.inventario_id AND l.anulada_at IS NULL
    AND (l.id = v_l.id OR (l.codigo = v_l.codigo AND l.product_id IS NOT DISTINCT FROM v_l.product_id
                           AND l.srs_resultado IS NOT DISTINCT FROM v_l.srs_resultado AND l.srs_registro IS NOT DISTINCT FROM v_l.srs_registro
                           AND (v_dirige OR l.contado_por = auth_employee_id())));
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO audit_logs (user_id, action, target_id, details, source)
  VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_SRS', p_linea::text, jsonb_build_object('srs', v_srs, 'lineas', n), 'ADMIN_PANEL');
  RETURN n;
END $function$;

CREATE OR REPLACE FUNCTION public.inventario_inicial_permisos(p_id bigint DEFAULT NULL::bigint)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT json_build_object(
    'puede_contar', public.inventario_inicial_dirige() OR (p_id IS NOT NULL AND p_id IN (SELECT public.inventario_inicial_mios())),
    'puede_crear_producto', coalesce(public.auth_has_module_permission('productos_editar_datos', 'can_view'), false) AND coalesce(public.auth_no_bloqueado(), false),
    'puede_cambiar_precio', coalesce(public.auth_has_module_permission('productos_editar_precios', 'can_view'), false) AND coalesce(public.auth_no_bloqueado(), false),
    'puede_resolver', public.inventario_inicial_dirige(),
    'puede_ver_costos', public.inventario_inicial_dirige(),
    'puede_cerrar', public.inventario_inicial_dirige(),
    'puede_aprobar', public.inventario_inicial_dirige(),
    'guarda_vineta', true,
    'guarda_srs', true);
$function$;

REVOKE EXECUTE ON FUNCTION public.inventario_inicial_srs_leer(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_anotar(bigint, uuid, text, integer, text, text, integer, text, date, integer, numeric, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_anotar(bigint, uuid, text, integer, text, text, integer, text, date, integer, numeric, jsonb) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_poner_srs(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_poner_srs(bigint, jsonb) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
