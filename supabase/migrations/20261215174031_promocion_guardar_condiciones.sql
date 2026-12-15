SET lock_timeout = '5s';

-- Guardar las condiciones de una promoción (decisión del usuario, 2026-12-15):
-- hasta agotar existencias, sin crédito y otras condiciones. Mismo permiso que
-- editar promociones; cada cambio queda en el historial de la promoción.
-- Al crear, la pantalla llama a crear_promocion / crear_promocion_laboratorio y
-- después a ésta: así no se cambia la firma de las de crear (una sobrecarga
-- vieja se quedaría con sus permisos).
-- get_promocion y get_promocion_laboratorio devuelven las tres columnas.

CREATE OR REPLACE FUNCTION public.promocion_guardar_condiciones(
  p_id bigint, p_hasta_agotar boolean, p_sin_credito boolean, p_condiciones_extra text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_row   public.promociones%ROWTYPE;
  v_extra text := nullif(btrim(coalesce(p_condiciones_extra, '')), '');
  v_antes text;
  v_despues text;
BEGIN
  IF public.auth_employee_id() IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.auth_has_module_permission('promociones', 'can_edit') THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: se requiere editar en Promociones';
  END IF;
  IF length(v_extra) > 500 THEN
    RAISE EXCEPTION 'Las otras condiciones van en 500 caracteres como máximo.';
  END IF;

  SELECT * INTO v_row FROM public.promociones WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NO_EXISTE: la promoción % no existe', p_id; END IF;

  v_antes := concat_ws(' · ', CASE WHEN v_row.hasta_agotar THEN 'hasta agotar existencias' END,
                       CASE WHEN v_row.sin_credito THEN 'menos crédito' ELSE 'todo tipo de pago' END,
                       v_row.condiciones_extra);
  v_despues := concat_ws(' · ', CASE WHEN coalesce(p_hasta_agotar, false) THEN 'hasta agotar existencias' END,
                         CASE WHEN coalesce(p_sin_credito, false) THEN 'menos crédito' ELSE 'todo tipo de pago' END,
                         v_extra);
  IF v_antes = v_despues THEN
    RETURN json_build_object('id', p_id, 'sin_cambio', true);
  END IF;

  UPDATE public.promociones
     SET hasta_agotar      = coalesce(p_hasta_agotar, false),
         sin_credito       = coalesce(p_sin_credito, false),
         condiciones_extra = v_extra,
         updated_at        = now()
   WHERE id = p_id;

  PERFORM public.promocion_log(p_id, NULL, NULL, 'condiciones', v_antes, v_despues, NULL);

  RETURN json_build_object('id', p_id, 'hasta_agotar', coalesce(p_hasta_agotar, false),
                           'sin_credito', coalesce(p_sin_credito, false), 'condiciones_extra', v_extra);
END $$;

REVOKE EXECUTE ON FUNCTION public.promocion_guardar_condiciones(bigint, boolean, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promocion_guardar_condiciones(bigint, boolean, boolean, text) TO authenticated, service_role;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.get_promocion(bigint)'::regprocedure);
  a text[] := ARRAY[
    $q$'nota', v_promo.nota, 'inicio', NULL$q$,
    $q$        'nota',   v_promo.nota,
$q$];
  b text[] := ARRAY[
    $q$'nota', v_promo.nota, 'hasta_agotar', v_promo.hasta_agotar, 'sin_credito', v_promo.sin_credito,
            'condiciones_extra', v_promo.condiciones_extra, 'inicio', NULL$q$,
    $q$        'nota',   v_promo.nota,
        'hasta_agotar', v_promo.hasta_agotar,
        'sin_credito', v_promo.sin_credito,
        'condiciones_extra', v_promo.condiciones_extra,
$q$];
  i int;
BEGIN
  IF v_def LIKE '%hasta_agotar%' THEN RAISE NOTICE 'get_promocion: ya aplicada'; RETURN; END IF;
  FOR i IN 1 .. cardinality(a) LOOP
    IF (length(v_def) - length(replace(v_def, a[i], ''))) / length(a[i]) <> 1 THEN
      RAISE EXCEPTION 'get_promocion: el trozo % no aparece exactamente 1 vez', i;
    END IF;
    v_def := replace(v_def, a[i], b[i]);
  END LOOP;
  EXECUTE v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.get_promocion_laboratorio(bigint,text)'::regprocedure);
  a constant text := $q$        'nota',        v_pm.nota,
$q$;
BEGIN
  IF v_def LIKE '%hasta_agotar%' THEN RAISE NOTICE 'get_promocion_laboratorio: ya aplicada'; RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'get_promocion_laboratorio: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, a, $q$        'nota',        v_pm.nota,
        'hasta_agotar', v_pm.hasta_agotar,
        'sin_credito', v_pm.sin_credito,
        'condiciones_extra', v_pm.condiciones_extra,
$q$);
  EXECUTE v_def;
END $$;
