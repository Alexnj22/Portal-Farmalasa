-- «Resolver» a mano lo que la caja no dejó confirmar solo (decisión del
-- usuario 2026-12-21): último recurso, sólo para los 4 cargos de
-- administración (Gerente General 2, Administrador 3, Talento Humano 11,
-- Supervisor/a de Ventas 13), con motivo obligatorio y en audit_logs. Aparece
-- a los 30 min: antes lo intenta solo `confirmar-pendientes-caja`.
--
-- p_clase    'cobro_mostrador' | 'solventacion' (la `clase` del juez).
--            'cobro_credito' y 'abonos_mostrador' NO van por acá: hay que leer
--            la caja y anotar los abonos (es lo que suma el efectivo al corte).
--            Van por creditos-erp, que usa el mismo freno
--            (`caja_puede_resolver`): `resolver_envio` {clave, decision, motivo,
--            abonos} y `resolver_abonos_mostrador` {id, motivo, abonos}. Acá
--            responden ANOTAR_EN_CREDITOS.
-- p_id       el `id` del juez
-- p_decision 'cobrada' | 'no_cobrada'. Un cobro mixto «cobrada» queda con sus
--            abonos por anotar: 'faltan_abonos', y el juez lo pasa a
--            'abonos_mostrador'.
-- p_motivo   10+ letras: qué se miró en la caja para decidir
--
-- Devuelve {ok, clase, id, decision, queda}. `queda` dice en qué paso quedó:
-- 'finalizada', 'faltan_abonos', 'guardada', 'sin_cobro' (el kiosco suelta el
-- candado) o 'en_caja'.
-- Errores (SQLSTATE 42501 / P0001): PERMISSION_DENIED, MOTIVO_CORTO,
-- DECISION_INVALIDA, ANOTAR_EN_CREDITOS, NO_PENDIENTE (ya no está en duda), TODAVIA_NO (< 30 min).
SET lock_timeout = '5s';

-- ¿Quien llama es de administración? El cargo EFECTIVO (auth_yo respeta un
-- cargo temporal). Lo usan esta función y creditos-erp `resolver_envio`.
CREATE OR REPLACE FUNCTION public.caja_puede_resolver()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT public.auth_employee_id() IS NOT NULL
     AND (coalesce((public.auth_yo()->>'r')::int, 0) IN (2, 3, 11, 13)
          OR coalesce((public.auth_yo()->>'s')::int, 0) IN (2, 3, 11, 13));
$$;
REVOKE EXECUTE ON FUNCTION public.caja_puede_resolver() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_puede_resolver() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.caja_resolver_pendiente(
  p_clase text, p_id text, p_decision text, p_motivo text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_motivo text := btrim(coalesce(p_motivo, ''));
  v_limite timestamptz := now() - interval '30 minutes';
  v_branch bigint;
  v_estado text;
  v_cuando timestamptz;
  v_guardada boolean;
  v_queda text;
  v_mixto boolean;
BEGIN
  IF NOT public.caja_puede_resolver() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED' USING ERRCODE = '42501';
  END IF;
  IF length(v_motivo) < 10 THEN RAISE EXCEPTION 'MOTIVO_CORTO'; END IF;

  IF p_clase = 'cobro_mostrador' THEN
    IF p_decision NOT IN ('cobrada', 'no_cobrada') THEN RAISE EXCEPTION 'DECISION_INVALIDA'; END IF;
    SELECT k.branch_id, k.estado, k.updated_at, (coalesce(k.respuestas, '{}'::jsonb) ? 'guardado'),
           EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(k.detalle->'mixto') = 'array' THEN k.detalle->'mixto' ELSE '[]'::jsonb END) x WHERE x->>'pago' <> 'credito')
      INTO v_branch, v_estado, v_cuando, v_guardada, v_mixto
      FROM public.cobro_kiosco_cobros k WHERE k.id::text = p_id FOR UPDATE;
    IF NOT FOUND OR v_estado NOT IN ('cobrando', 'finalizando', 'incierta') THEN RAISE EXCEPTION 'NO_PENDIENTE'; END IF;
    IF v_cuando > v_limite THEN RAISE EXCEPTION 'TODAVIA_NO'; END IF;
    IF p_decision = 'cobrada' AND v_mixto THEN
      UPDATE public.cobro_kiosco_cobros SET estado = 'finalizada', error = NULL, updated_at = now(),
             respuestas = coalesce(respuestas, '{}'::jsonb) || jsonb_build_object('abonos_en_curso', jsonb_build_object('abonando', 0))
       WHERE id::text = p_id;
      v_queda := 'faltan_abonos';
    ELSIF p_decision = 'cobrada' THEN
      UPDATE public.cobro_kiosco_cobros SET estado = 'finalizada', error = NULL, updated_at = now() WHERE id::text = p_id;
      v_queda := 'finalizada';
    ELSIF v_guardada THEN
      UPDATE public.cobro_kiosco_cobros SET estado = 'guardada', error = 'Resuelto a mano: ' || v_motivo, updated_at = now() WHERE id::text = p_id;
      v_queda := 'guardada';
    ELSE
      DELETE FROM public.cobro_kiosco_cobros WHERE id::text = p_id;
      v_queda := 'sin_cobro';
    END IF;

  ELSIF p_clase = 'solventacion' THEN
    IF p_decision NOT IN ('cobrada', 'no_cobrada') THEN RAISE EXCEPTION 'DECISION_INVALIDA'; END IF;
    SELECT s.branch_id, s.estado, s.updated_at, (coalesce(s.respuestas, '{}'::jsonb) ? 'guardado')
      INTO v_branch, v_estado, v_cuando, v_guardada
      FROM public.solventaciones s WHERE s.id::text = p_id FOR UPDATE;
    IF NOT FOUND OR v_estado NOT IN ('enviando_venta', 'cobrando', 'incierta') THEN RAISE EXCEPTION 'NO_PENDIENTE'; END IF;
    IF v_cuando > v_limite THEN RAISE EXCEPTION 'TODAVIA_NO'; END IF;
    v_queda := CASE WHEN p_decision = 'cobrada' THEN 'finalizada' WHEN v_guardada THEN 'guardada' ELSE 'en_caja' END;
    UPDATE public.solventaciones
       SET estado = v_queda, error = CASE WHEN p_decision = 'cobrada' THEN NULL ELSE 'Resuelto a mano: ' || v_motivo END,
           updated_at = now()
     WHERE id::text = p_id;

  ELSIF p_clase IN ('cobro_credito', 'abonos_mostrador') THEN
    RAISE EXCEPTION 'ANOTAR_EN_CREDITOS';

  ELSE
    RAISE EXCEPTION 'DECISION_INVALIDA';
  END IF;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity, branch_id)
  VALUES (v_yo, (SELECT name FROM public.employees WHERE id = v_yo), 'CAJA_PENDIENTE_RESUELTO_A_MANO', p_id,
          jsonb_build_object('clase', p_clase, 'decision', p_decision, 'motivo', v_motivo,
                             'estado_antes', v_estado, 'queda', v_queda),
          'ADMIN_PANEL', 'WARNING', v_branch);

  RETURN json_build_object('ok', true, 'clase', p_clase, 'id', p_id, 'decision', p_decision, 'queda', v_queda);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.caja_resolver_pendiente(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_resolver_pendiente(text, text, text, text) TO authenticated, service_role;
