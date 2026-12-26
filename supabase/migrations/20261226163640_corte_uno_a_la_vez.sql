-- Un corte a la vez por sucursal (C, Z y cierre automático).
--
-- `hacer-corte-caja` revisaba si había un corte sin resolver en `cortes_caja`,
-- pero esa fila aparece después de hacerse el corte: dos peticiones a la vez no
-- se veían entre sí y las dos llegaban a la caja.
--
-- Una fila por sucursal dice en qué va el último corte:
--   LIBRE         nadie está cortando.
--   EN_CURSO      alguien lo tomó y todavía no le ha mandado nada a la caja.
--   ENVIADO       ya se le mandó a la caja y no se sabe si salió.
--   HECHO         la caja contestó que sí; se suelta al aparecer en `cortes_caja`.
--
-- El vencimiento nunca abre solo la puerta a un segundo corte: sólo se vence lo
-- que NO llegó a la caja. Lo demás contesta `por_verificar`, y quien pide tiene
-- que leer la lista de cortes de la caja antes de seguir.
--
-- Tres modos, en una fila de `security_config` y sin otra migración:
--   apagado   limite = 0 (o sin fila). Nace así.
--   observar  toma, suelta, lee la lista de la caja y anota lo que habría hecho,
--             en segundo plano: nunca frena un corte ni lo hace esperar.
--   exigir    frena.
--   Observar: UPDATE security_config SET estado = 'observar', limite = NULL WHERE key = 'corte_uno_a_la_vez';
--   Exigir:   UPDATE security_config SET estado = 'exigir',   limite = NULL WHERE key = 'corte_uno_a_la_vez';
--   Apagar:   UPDATE security_config SET limite = 0 WHERE key = 'corte_uno_a_la_vez';
SET lock_timeout = '5s';

CREATE TABLE public.caja_corte_en_curso (
  branch_id     bigint PRIMARY KEY REFERENCES public.branches(id),
  token         uuid NOT NULL DEFAULT gen_random_uuid(),
  estado        text NOT NULL DEFAULT 'LIBRE'
                CHECK (estado IN ('LIBRE','EN_CURSO','ENVIADO','HECHO')),
  tipo          text CHECK (tipo IN ('C','Z')),
  pedido_por    uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  automatico    boolean NOT NULL DEFAULT false,
  tomado_at     timestamptz,
  enviado_at    timestamptz,
  erp_corte_id  integer,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX caja_corte_en_curso_pedido_por_idx ON public.caja_corte_en_curso (pedido_por);
COMMENT ON TABLE public.caja_corte_en_curso IS
  'Una fila por sucursal: en qué va el corte que se está haciendo. La escribe sólo hacer-corte-caja, por sus funciones.';

ALTER TABLE public.caja_corte_en_curso ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.caja_corte_en_curso FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.caja_corte_en_curso TO authenticated;
GRANT ALL ON public.caja_corte_en_curso TO service_role;
CREATE POLICY caja_corte_en_curso_ver ON public.caja_corte_en_curso FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('cortes_caja', 'can_view'))
         AND ((SELECT public.auth_module_scope('cortes_caja')) = 'ALL'
              OR branch_id = (SELECT public.auth_employee_branch_id())));
CREATE POLICY bloqueo_global ON public.caja_corte_en_curso AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));

INSERT INTO public.security_config (key, estado, limite, nota)
VALUES ('corte_uno_a_la_vez', 'observar', 0,
        'Un solo corte a la vez por sucursal. limite 0 = apagado; sin limite: «observar» sólo anota, «exigir» frena.')
ON CONFLICT (key) DO NOTHING;

CREATE FUNCTION public.caja_corte_modo()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT coalesce((SELECT CASE WHEN limite = 0 THEN 'apagado' WHEN estado = 'exigir' THEN 'exigir' ELSE 'observar' END
                     FROM public.security_config WHERE key = 'corte_uno_a_la_vez'), 'apagado');
$$;

-- ── Qué hizo, o qué habría hecho ────────────────────────────────────────────
CREATE TABLE public.caja_corte_freno_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id     bigint NOT NULL REFERENCES public.branches(id),
  tipo          text NOT NULL,
  modo          text NOT NULL,
  -- pasa · en_curso · sin_verificar · sin_llegar · fallo
  resultado     text NOT NULL,
  erp_corte_id  integer,
  lista_leida   boolean,
  lista_cortes  integer,
  lista_tiene_el_corte boolean,
  detalle       text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX caja_corte_freno_log_branch_idx ON public.caja_corte_freno_log (branch_id, created_at);
COMMENT ON TABLE public.caja_corte_freno_log IS
  'Lo que decidió el freno de un corte a la vez, o lo que habría decidido en modo observar. Se guarda 90 días.';
ALTER TABLE public.caja_corte_freno_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.caja_corte_freno_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.caja_corte_freno_log TO authenticated;
GRANT ALL ON public.caja_corte_freno_log TO service_role;
CREATE POLICY caja_corte_freno_log_ver ON public.caja_corte_freno_log FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('cortes_caja', 'can_view'))
         AND ((SELECT public.auth_module_scope('cortes_caja')) = 'ALL'
              OR branch_id = (SELECT public.auth_employee_branch_id())));
CREATE POLICY bloqueo_global ON public.caja_corte_freno_log AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado()));

CREATE FUNCTION public.caja_corte_freno_anotar(
  p_branch_id integer, p_tipo text, p_modo text, p_resultado text, p_erp_corte_id integer,
  p_lista_leida boolean, p_lista_cortes integer, p_lista_tiene boolean, p_detalle text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  INSERT INTO public.caja_corte_freno_log (branch_id, tipo, modo, resultado, erp_corte_id,
                                           lista_leida, lista_cortes, lista_tiene_el_corte, detalle)
  VALUES (p_branch_id, p_tipo, p_modo, p_resultado, p_erp_corte_id,
          p_lista_leida, p_lista_cortes, p_lista_tiene, left(p_detalle, 300));
  DELETE FROM public.caja_corte_freno_log WHERE branch_id = p_branch_id AND created_at < now() - interval '90 days';
END $$;

-- ── Tomar ───────────────────────────────────────────────────────────────────
CREATE FUNCTION public.caja_corte_tomar(p_branch_id integer, p_tipo text, p_por uuid, p_automatico boolean)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  -- Sin haber llegado a la caja, lo tomado se vence solo: antes de enviar se
  -- vuelve a comprobar el token, así que uno vencido ya no puede cortar.
  c_vence  constant interval := interval '3 minutes';
  -- Mandado y sin respuesta: la caja todavía puede estar haciéndolo.
  c_sin_respuesta constant interval := interval '5 minutes';
  -- Hecho y sin aparecer en el portal: lo normal son 2 segundos.
  c_sin_aparecer  constant interval := interval '1 minute';
  f public.caja_corte_en_curso;
BEGIN
  IF public.caja_corte_modo() = 'apagado' THEN
    RETURN json_build_object('tomado', true, 'token', NULL);
  END IF;
  IF p_tipo NOT IN ('C','Z') THEN RAISE EXCEPTION 'TIPO_DE_CORTE_INVALIDO'; END IF;

  INSERT INTO public.caja_corte_en_curso (branch_id) VALUES (p_branch_id) ON CONFLICT DO NOTHING;
  -- La segunda petición espera aquí a la primera, que sólo dura esta función.
  SELECT * INTO f FROM public.caja_corte_en_curso WHERE branch_id = p_branch_id FOR UPDATE;

  IF f.estado = 'LIBRE'
     OR (f.estado = 'EN_CURSO' AND f.tomado_at < clock_timestamp() - c_vence)
     OR (f.estado = 'HECHO' AND EXISTS (SELECT 1 FROM public.cortes_caja c
                                         WHERE c.branch_id = p_branch_id AND c.erp_corte_id = f.erp_corte_id)) THEN
    UPDATE public.caja_corte_en_curso
       SET token = gen_random_uuid(), estado = 'EN_CURSO', tipo = p_tipo, pedido_por = p_por,
           automatico = coalesce(p_automatico, false), tomado_at = clock_timestamp(),
           enviado_at = NULL, erp_corte_id = NULL, updated_at = clock_timestamp()
     WHERE branch_id = p_branch_id RETURNING * INTO f;
    RETURN json_build_object('tomado', true, 'token', f.token);
  END IF;

  RETURN json_build_object(
    'tomado', false,
    'motivo', CASE WHEN (f.estado = 'ENVIADO' AND f.enviado_at < clock_timestamp() - c_sin_respuesta)
                     OR (f.estado = 'HECHO'   AND f.enviado_at < clock_timestamp() - c_sin_aparecer)
                   THEN 'por_verificar' ELSE 'en_curso' END,
    'token', f.token, 'estado', f.estado, 'tipo', f.tipo, 'erp_corte_id', f.erp_corte_id,
    'enviado_at', f.enviado_at, 'automatico', f.automatico);
END $$;

-- ── Justo antes de mandarlo a la caja ───────────────────────────────────────
-- `false` = otro lo tomó mientras tanto: no se manda.
CREATE FUNCTION public.caja_corte_enviar(p_branch_id integer, p_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  UPDATE public.caja_corte_en_curso
     SET estado = 'ENVIADO', enviado_at = clock_timestamp(), updated_at = clock_timestamp()
   WHERE branch_id = p_branch_id AND token = p_token AND estado = 'EN_CURSO';
  RETURN FOUND;
END $$;

-- ── Cómo terminó ────────────────────────────────────────────────────────────
-- Con número: salió. Sin número: no salió y queda libre. Sólo con su token.
CREATE FUNCTION public.caja_corte_terminar(p_branch_id integer, p_token uuid, p_erp_corte_id integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  UPDATE public.caja_corte_en_curso
     SET estado = CASE WHEN p_erp_corte_id IS NULL THEN 'LIBRE' ELSE 'HECHO' END,
         erp_corte_id = p_erp_corte_id, updated_at = clock_timestamp()
   WHERE branch_id = p_branch_id AND token = p_token AND estado <> 'LIBRE';
  RETURN FOUND;
END $$;

REVOKE EXECUTE ON FUNCTION public.caja_corte_tomar(integer, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.caja_corte_enviar(integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.caja_corte_terminar(integer, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.caja_corte_modo() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.caja_corte_freno_anotar(integer, text, text, text, integer, boolean, integer, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.caja_corte_modo() TO service_role;
GRANT EXECUTE ON FUNCTION public.caja_corte_freno_anotar(integer, text, text, text, integer, boolean, integer, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.caja_corte_tomar(integer, text, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.caja_corte_enviar(integer, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.caja_corte_terminar(integer, uuid, integer) TO service_role;
