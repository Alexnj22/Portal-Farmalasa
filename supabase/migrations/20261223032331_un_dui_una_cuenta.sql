SET lock_timeout = '5s';

-- Un DUI, una cuenta (2026-12-22, decisión del usuario): si ya está en una
-- ficha, en una cuenta por confirmar o en un registro pendiente con otro
-- teléfono, la app manda a la persona con la farmacia. El mismo DUI con el
-- mismo teléfono entra a la suya antes de llegar aquí.
CREATE FUNCTION public.app_dui_ocupado(p_documento text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT EXISTS (SELECT 1 FROM public.app_cuentas_por_confirmar k WHERE k.dui_declarado = d.n AND k.estado IN ('por_confirmar', 'por_revisar'))
      OR EXISTS (SELECT 1 FROM public.app_cliente_preregistros r WHERE r.documento = d.n AND r.estado = 'pendiente')
      OR EXISTS (SELECT 1 FROM public.customers c WHERE c.fusionada_en_id IS NULL AND c.anonimizada_at IS NULL
                    AND d.n IN (regexp_replace(coalesce(c.dui, ''), '\D', '', 'g'), regexp_replace(coalesce(c.nit, ''), '\D', '', 'g')))
    FROM (SELECT regexp_replace(coalesce(p_documento, ''), '\D', '', 'g') n) d WHERE length(d.n) = 9;
$$;
REVOKE EXECUTE ON FUNCTION public.app_dui_ocupado(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_dui_ocupado(text) TO service_role;

-- La garantía: por DUI, ya no por DUI y teléfono.
DROP INDEX public.app_cuentas_por_confirmar_declarado_uq;
CREATE UNIQUE INDEX app_cuentas_por_confirmar_declarado_uq ON public.app_cuentas_por_confirmar (dui_declarado)
  WHERE estado IN ('por_confirmar', 'por_revisar');
DROP INDEX public.app_cliente_preregistros_doc_pendiente_uq;
CREATE UNIQUE INDEX app_cliente_preregistros_doc_pendiente_uq ON public.app_cliente_preregistros (documento) WHERE estado = 'pendiente';

CREATE OR REPLACE FUNCTION public.app_registro_crear(p jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_doc    text := regexp_replace(coalesce(p ->> 'documento', ''), '\D', '', 'g');
  v_tel    text := right(regexp_replace(coalesce(p ->> 'telefono', ''), '\D', '', 'g'), 8);
  v_nombre text := upper(btrim(regexp_replace(coalesce(p ->> 'nombre', ''), '\s+', ' ', 'g')));
  v_correo text := nullif(lower(btrim(coalesce(p ->> 'email', ''))), '');
  v_nac    date := nullif(p ->> 'fecha_nacimiento', '')::date;
  v_choque text;
  v_pre    public.app_cliente_preregistros%ROWTYPE;
  v_id     bigint;
BEGIN
  IF length(v_doc) <> 9 OR NOT public.es_dui_valido(v_doc) OR length(v_tel) <> 8
     OR length(v_nombre) NOT BETWEEN 5 AND 120 OR position(' ' IN v_nombre) = 0
     OR nullif(btrim(coalesce(p ->> 'departamento', '')), '') IS NULL
     OR nullif(btrim(coalesce(p ->> 'municipio', '')), '') IS NULL
     OR nullif(btrim(coalesce(p ->> 'distrito', '')), '') IS NULL THEN
    RAISE EXCEPTION 'DATOS_INVALIDOS';
  END IF;
  -- Dos envíos a la vez con el mismo DUI: entra uno y el otro ve lo que hizo.
  PERFORM pg_advisory_xact_lock(hashtextextended('app_registro:' || v_doc, 0));

  -- El mismo registro repetido (se cortó la respuesta): lo que ya creó.
  SELECT k.customer_id INTO v_id FROM public.app_cuentas_por_confirmar k
   WHERE k.dui_declarado = v_doc AND k.telefono = v_tel AND k.estado IN ('por_confirmar', 'por_revisar');
  IF FOUND THEN RETURN json_build_object('estado', 'creada', 'customer_id', v_id, 'ya', true); END IF;
  SELECT * INTO v_pre FROM public.app_cliente_preregistros
   WHERE documento = v_doc AND telefono = v_tel AND estado = 'pendiente';
  IF FOUND THEN RETURN json_build_object('estado', 'pendiente', 'preregistro_id', v_pre.id); END IF;

  -- Ese DUI ya tiene cuenta, con otro teléfono: no se abre otra.
  IF public.app_dui_ocupado(v_doc) THEN RETURN json_build_object('estado', 'dui_ocupado'); END IF;

  v_choque := CASE
    WHEN EXISTS (SELECT 1 FROM public.customers c
                  WHERE c.search_name = lower(translate(v_nombre, 'ÁÉÍÓÚÜÑáéíóúüñ', 'aeiouunaeiouun'))
                     OR upper(btrim(c.name)) = v_nombre) THEN 'nombre'
    WHEN public.es_cliente_mostrador(v_nombre, NULL)
      OR v_nombre ~ '^(CLIENTES? VARIOS|CLIENTE FRECUENTE|CONSUMIDOR FINAL)' THEN 'nombre'
    -- Un teléfono de muchas fichas no deja volver a entrar: que lo vea la sucursal.
    WHEN NOT public.telefono_identifica(v_tel) THEN 'telefono'
    WHEN (SELECT count(*) FROM public.app_cuentas_por_confirmar k
           WHERE k.telefono = v_tel AND k.estado <> 'confirmada') >= 3 THEN 'telefono'
  END;

  IF v_choque IS NULL THEN
    BEGIN
      INSERT INTO public.customers (name, phone, email, departamento, municipio, distrito, categoria, fecha_nacimiento)
      VALUES (v_nombre, left(v_tel, 4) || '-' || right(v_tel, 4), v_correo,
              p ->> 'departamento', p ->> 'municipio', p ->> 'distrito', 'Consumidor', v_nac)
      RETURNING id INTO v_id;
      INSERT INTO public.app_cuentas_por_confirmar (customer_id, dui_declarado, telefono) VALUES (v_id, v_doc, v_tel);
    EXCEPTION WHEN unique_violation THEN v_id := NULL; v_choque := 'nombre';
    END;
  END IF;

  INSERT INTO public.app_cliente_preregistros
    (nombre, documento, telefono, email, fecha_nacimiento, acepta_programa, acepta_promociones, version_aviso,
     estado, customer_id, resuelto_at)
  VALUES (v_nombre, v_doc, v_tel, v_correo, v_nac, true, coalesce((p ->> 'acepta_promociones')::boolean, false), p ->> 'version_aviso',
          CASE WHEN v_id IS NULL THEN 'pendiente' ELSE 'vinculado' END, v_id, CASE WHEN v_id IS NOT NULL THEN now() END)
  RETURNING * INTO v_pre;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, source, severity, details)
  VALUES (NULL, 'App de clientes', 'APP_REGISTRO_COMPLETO', coalesce(v_id::text, v_pre.id::text), 'SYSTEM', 'INFO',
          jsonb_build_object('customer_id', v_id, 'preregistro_id', v_pre.id, 'por_revisar', v_choque));

  RETURN json_build_object('estado', CASE WHEN v_id IS NULL THEN 'pendiente' ELSE 'creada' END,
                           'customer_id', v_id, 'preregistro_id', v_pre.id, 'nuevo', true);
END;
$function$;
