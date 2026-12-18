-- Finiquito: el rubro de la Quincena 25 (D. L. 499; obligatoria en el sector
-- privado desde 2027). Una baja desde 2027 la paga proporcional en la
-- liquidación, así que el finiquito la trae como rubro propio. Integración,
-- 2026-12-18 (pedido del usuario: la Quincena 25 «similar» al aguinaldo).
SET lock_timeout = '5s';

ALTER TABLE public.finiquitos ADD COLUMN IF NOT EXISTS quincena25 numeric(12,2) CHECK (coalesce(quincena25, 0) >= 0);

CREATE OR REPLACE FUNCTION public.confirmar_finiquito(p_documento uuid, p_rubros jsonb, p_leido jsonb DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo    uuid := (SELECT public.auth_employee_id());
  v_baja  record;
  v_prev  bigint;
  v_fila  public.finiquitos%ROWTYPE;
BEGIN
  IF v_yo IS NULL OR NOT (SELECT public.auth_can_edit_any(ARRAY['staff_detail'])) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  -- Lo que el lector dijo que NO es un finiquito no se confirma.
  IF (p_leido->>'es_finiquito') = 'false' THEN
    RAISE EXCEPTION 'NO_ES_FINIQUITO' USING ERRCODE = '22023';
  END IF;
  IF p_rubros IS NULL OR jsonb_typeof(p_rubros) <> 'object' THEN
    RAISE EXCEPTION 'RUBROS_INVALIDOS' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_baja FROM public.finiquito_baja_del_documento(p_documento);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DOCUMENTO_SIN_BAJA' USING ERRCODE = 'P0002';
  END IF;

  SELECT f.id INTO v_prev FROM public.finiquitos f
   WHERE f.documento_id = p_documento AND f.reemplazado_el IS NULL FOR UPDATE;
  IF v_prev IS NOT NULL THEN
    UPDATE public.finiquitos SET reemplazado_el = now() WHERE id = v_prev;
  END IF;

  INSERT INTO public.finiquitos (employee_id, documento_id, evento_id, leido,
    salario_pendiente, vacaciones, aguinaldo, quincena25, indemnizacion, prestacion_renuncia, otros, descuentos, total,
    fecha_pago, nombre_en_documento, monto_acordado, confirmado_por)
  VALUES (v_baja.employee_id, p_documento, v_baja.evento_id, p_leido,
    public.finiquito_monto(p_rubros, 'salario_pendiente'), public.finiquito_monto(p_rubros, 'vacaciones'),
    public.finiquito_monto(p_rubros, 'aguinaldo'), public.finiquito_monto(p_rubros, 'quincena25'),
    public.finiquito_monto(p_rubros, 'indemnizacion'),
    public.finiquito_monto(p_rubros, 'prestacion_renuncia'),
    public.finiquito_lista(p_rubros, 'otros'), public.finiquito_lista(p_rubros, 'descuentos'),
    public.finiquito_monto(p_rubros, 'total'),
    CASE WHEN coalesce(p_rubros->>'fecha_pago', '') ~ '^\d{4}-\d{2}-\d{2}$' THEN (p_rubros->>'fecha_pago')::date END,
    left(nullif(btrim(coalesce(p_rubros->>'nombre_en_documento', '')), ''), 200),
    v_baja.monto_acordado, v_yo)
  RETURNING * INTO v_fila;

  IF v_prev IS NOT NULL THEN
    UPDATE public.finiquitos SET reemplazado_por = v_fila.id WHERE id = v_prev;
  END IF;

  RETURN json_build_object(
    'id', v_fila.id, 'employee_id', v_fila.employee_id, 'documento_id', v_fila.documento_id,
    'aguinaldo', v_fila.aguinaldo, 'quincena25', v_fila.quincena25, 'total', v_fila.total, 'monto_acordado', v_fila.monto_acordado,
    'cuadra_con_acordado', CASE WHEN v_fila.total IS NOT NULL AND v_fila.monto_acordado IS NOT NULL
                                THEN abs(v_fila.total - v_fila.monto_acordado) < 0.01 END,
    'reemplazo', v_prev IS NOT NULL);
END $function$;
