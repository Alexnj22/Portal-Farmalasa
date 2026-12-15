SET lock_timeout = '5s';

-- El médico guardado lleva a quién llamar (pedido del usuario, 2026-12-15,
-- cambio 8). Decisión del usuario: «si no tiene agregado uno, sí; si tiene
-- uno, ya no lo puede modificar: agregar uno nuevo y poner un alias». O sea:
-- los teléfonos se AGREGAN, nunca se cambian ni se borran, cada uno con su
-- alias («Clínica», «Celular»); desde el segundo el alias es obligatorio.
-- Si el médico también es cliente, su ficha se ELIGE de la lista de clientes
-- (nunca se cruza por nombre), una sola vez, y su teléfono sale de la ficha.
-- El médico sigue naciendo sólo del registro del Consejo.

CREATE TABLE IF NOT EXISTS public.medico_telefonos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  medico_id bigint NOT NULL REFERENCES public.medicos(id) ON DELETE CASCADE,
  telefono text NOT NULL CHECK (telefono ~ '^[0-9]{8,15}$'),
  alias text CHECK (alias IS NULL OR (btrim(alias) <> '' AND length(alias) <= 40)),
  agregado_por uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (medico_id, telefono)
);
ALTER TABLE public.medico_telefonos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS medico_telefonos_select ON public.medico_telefonos;
CREATE POLICY medico_telefonos_select ON public.medico_telefonos FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('ventas_perdidas', 'can_view'))
         OR (SELECT public.auth_has_module_permission('bitacoras', 'can_view')));

ALTER TABLE public.medicos
  ADD COLUMN IF NOT EXISTS cliente_id bigint REFERENCES public.customers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS medicos_cliente_idx ON public.medicos (cliente_id) WHERE cliente_id IS NOT NULL;

-- Con quién hablar: lo lee quien ve ventas perdidas o el libro de recetas.
CREATE OR REPLACE FUNCTION public.medico_contacto(p_medico bigint)
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT ((SELECT public.auth_has_module_permission('ventas_perdidas', 'can_view'))
          OR (SELECT public.auth_has_module_permission('bitacoras', 'can_view'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT json_build_object(
    'cliente_id', m.cliente_id,
    'cliente', (SELECT c.name FROM public.customers c WHERE c.id = m.cliente_id),
    'telefono_cliente', (SELECT nullif(btrim(coalesce(c.phone, c.telefono2)), '') FROM public.customers c WHERE c.id = m.cliente_id),
    'telefonos', coalesce((SELECT json_agg(json_build_object('id', t.id, 'telefono', t.telefono, 'alias', t.alias) ORDER BY t.created_at)
                             FROM public.medico_telefonos t WHERE t.medico_id = m.id), '[]'::json))
    FROM public.medicos m WHERE m.id = p_medico);
END $$;
REVOKE EXECUTE ON FUNCTION public.medico_contacto(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.medico_contacto(bigint) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.medico_agregar_telefono(p_medico bigint, p_telefono text, p_alias text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp uuid := public.auth_employee_id();
  v_tel text := regexp_replace(coalesce(p_telefono, ''), '[^0-9]', '', 'g');
  v_alias text := nullif(regexp_replace(btrim(coalesce(p_alias, '')), '\s+', ' ', 'g'), '');
BEGIN
  IF v_emp IS NULL OR NOT ((SELECT public.auth_has_module_permission('bitacoras', 'can_edit'))
                           OR (SELECT public.auth_has_module_permission('ventas_perdidas', 'can_edit'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.medicos WHERE id = p_medico FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ese médico no está guardado.'; END IF;
  IF v_tel !~ '^[0-9]{8,15}$' THEN RAISE EXCEPTION 'El teléfono no está completo.'; END IF;
  IF length(v_alias) > 40 THEN RAISE EXCEPTION 'El alias es muy largo.'; END IF;
  IF EXISTS (SELECT 1 FROM public.medico_telefonos WHERE medico_id = p_medico AND telefono = v_tel) THEN
    RAISE EXCEPTION 'Ese teléfono ya está guardado.';
  END IF;
  IF v_alias IS NULL AND EXISTS (SELECT 1 FROM public.medico_telefonos WHERE medico_id = p_medico) THEN
    RAISE EXCEPTION 'Ponle un alias para distinguirlo del otro teléfono.';
  END IF;
  INSERT INTO public.medico_telefonos (medico_id, telefono, alias, agregado_por) VALUES (p_medico, v_tel, v_alias, v_emp);
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'MEDICO_TELEFONO_AGREGADO', p_medico::text, jsonb_build_object('telefono', v_tel, 'alias', v_alias), 'ADMIN_PANEL');
  RETURN public.medico_contacto(p_medico);
END $$;

CREATE OR REPLACE FUNCTION public.medico_ligar_cliente(p_medico bigint, p_cliente_id bigint)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE v_emp uuid := public.auth_employee_id(); m public.medicos; v_cliente bigint;
BEGIN
  IF v_emp IS NULL OR NOT ((SELECT public.auth_has_module_permission('bitacoras', 'can_edit'))
                           OR (SELECT public.auth_has_module_permission('ventas_perdidas', 'can_edit'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.medicos WHERE id = p_medico FOR UPDATE;
  IF m.id IS NULL THEN RAISE EXCEPTION 'Ese médico no está guardado.'; END IF;
  -- Una ficha fusionada apunta a la que quedó.
  SELECT coalesce(c.fusionada_en_id, c.id) INTO v_cliente FROM public.customers c WHERE c.id = p_cliente_id;
  IF v_cliente IS NULL OR public.cliente_es_generico(v_cliente) THEN
    RAISE EXCEPTION 'Elige al médico del listado de clientes.';
  END IF;
  IF m.cliente_id = v_cliente THEN RETURN public.medico_contacto(p_medico); END IF;
  IF m.cliente_id IS NOT NULL THEN RAISE EXCEPTION 'Este médico ya está ligado a un cliente.'; END IF;
  UPDATE public.medicos SET cliente_id = v_cliente, updated_at = now() WHERE id = m.id;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'MEDICO_LIGADO_A_CLIENTE', m.id::text, jsonb_build_object('cliente_id', v_cliente), 'ADMIN_PANEL');
  RETURN public.medico_contacto(p_medico);
END $$;

-- Ponerle alias a un teléfono que no lo tiene (el primero se guarda sin él).
-- Un alias puesto tampoco se cambia: misma regla que el número.
CREATE OR REPLACE FUNCTION public.medico_telefono_alias(p_telefono_id bigint, p_alias text)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp uuid := public.auth_employee_id(); t public.medico_telefonos;
  v_alias text := nullif(regexp_replace(btrim(coalesce(p_alias, '')), '\s+', ' ', 'g'), '');
BEGIN
  IF v_emp IS NULL OR NOT ((SELECT public.auth_has_module_permission('bitacoras', 'can_edit'))
                           OR (SELECT public.auth_has_module_permission('ventas_perdidas', 'can_edit'))) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO t FROM public.medico_telefonos WHERE id = p_telefono_id FOR UPDATE;
  IF t.id IS NULL THEN RAISE EXCEPTION 'Ese teléfono no está guardado.'; END IF;
  IF v_alias IS NULL THEN RAISE EXCEPTION 'Escribe el alias.'; END IF;
  IF length(v_alias) > 40 THEN RAISE EXCEPTION 'El alias es muy largo.'; END IF;
  IF t.alias IS NOT NULL THEN
    IF t.alias = v_alias THEN RETURN public.medico_contacto(t.medico_id); END IF;
    RAISE EXCEPTION 'Ese teléfono ya tiene alias.';
  END IF;
  UPDATE public.medico_telefonos SET alias = v_alias WHERE id = t.id;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_emp, 'MEDICO_TELEFONO_ALIAS', t.medico_id::text, jsonb_build_object('telefono', t.telefono, 'alias', v_alias), 'ADMIN_PANEL');
  RETURN public.medico_contacto(t.medico_id);
END $$;

REVOKE EXECUTE ON FUNCTION public.medico_telefono_alias(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.medico_telefono_alias(bigint, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.medico_agregar_telefono(bigint, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.medico_ligar_cliente(bigint, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.medico_agregar_telefono(bigint, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.medico_ligar_cliente(bigint, bigint) TO authenticated, service_role;

-- La lista por médico devuelve con quién hablar.
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.ventas_perdidas_por_medico(date,date)'::regprocedure);
  a constant text := $q$SELECT m.id AS medico_id, m.nombre AS medico, m.numero_junta,$q$;
BEGIN
  IF v_def LIKE '%medico_contacto%' THEN RAISE NOTICE 'ventas_perdidas_por_medico: ya aplicada'; RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'ventas_perdidas_por_medico: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, a, $q$SELECT m.id AS medico_id, m.nombre AS medico, m.numero_junta,
               public.medico_contacto(m.id) AS contacto,$q$);
  EXECUTE v_def;
END $$;
