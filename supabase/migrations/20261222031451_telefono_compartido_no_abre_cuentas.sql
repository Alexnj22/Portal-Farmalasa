-- Un teléfono que está en muchas fichas, o que es de una sucursal, no prueba
-- quién es nadie: con él y un DUI ajeno se abría la cuenta de otra persona.
-- UNA regla (`telefono_identifica`), y la usan las tres puertas que piden
-- documento + teléfono. Las familias (2 a 9 fichas) siguen entrando.
-- Partido de las definiciones vivas del 2026-12-21.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.telefono_identifica(p_telefono text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  -- Desde cuántas fichas un número deja de ser de una familia.
  TOPE constant integer := 10;
  v_tel text := right(regexp_replace(coalesce(p_telefono, ''), '\D', '', 'g'), 8);
  v_n integer;
BEGIN
  IF length(v_tel) <> 8 THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.branches b
              WHERE v_tel IN (right(regexp_replace(coalesce(b.phone, ''), '\D', '', 'g'), 8),
                              right(regexp_replace(coalesce(b.cell, ''), '\D', '', 'g'), 8))) THEN
    RETURN false;
  END IF;
  -- El LIMIT corta apenas llega al tope. Las fusionadas no cuentan: son la
  -- misma persona que su ficha principal.
  SELECT count(*) INTO v_n FROM (
    SELECT 1 FROM public.customers c
     WHERE c.fusionada_en_id IS NULL AND c.anonimizada_at IS NULL
       AND v_tel IN (right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 8),
                     right(regexp_replace(coalesce(c.telefono2, ''), '\D', '', 'g'), 8))
     LIMIT TOPE) x;
  RETURN v_n < TOPE;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.telefono_identifica(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.telefono_identifica(text) TO service_role;
COMMENT ON FUNCTION public.telefono_identifica(text) IS
  'false si el número está en 10 fichas o más o es de una sucursal: no sirve como prueba de identidad.';

-- == puertas: cambia sólo la línea del teléfono; permisos intactos ==

CREATE OR REPLACE FUNCTION public.puntos_cliente_por_documento(p_documento text, p_telefono text DEFAULT NULL::text)
 RETURNS TABLE(id bigint, name text, dui text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_doc  text := upper(regexp_replace(coalesce(p_documento,''), '[^A-Za-z0-9]', '', 'g'));
  v_num  text := regexp_replace(coalesce(p_documento,''), '\D', '', 'g');
  v_tel  text := right(regexp_replace(coalesce(p_telefono,''), '\D', '', 'g'), 8);
  v_hay_tel boolean := length(v_tel) = 8;
BEGIN
  IF length(v_doc) < 7 THEN RETURN; END IF;
  -- Un número de muchas fichas o de una sucursal no identifica a nadie: es
  -- como no haberlo escrito. Se decide antes de mirar el documento, para que
  -- la respuesta (y lo que tarda) no diga si ese documento existe.
  v_hay_tel := v_hay_tel AND public.telefono_identifica(v_tel);

  RETURN QUERY
  WITH cand AS (
    -- 1 · el código. Es nuestro y es único, así que no puede empatar consigo
    --     mismo; sí podría empatar con un pasaporte de 7 caracteres, y por eso
    --     el conteo final sigue exigiendo uno solo.
    SELECT c.id, c.name, c.dui, true AS por_codigo
      FROM public.puntos_codigo_acceso k
      JOIN public.customers c ON c.id = k.customer_id
     WHERE k.codigo = v_doc
    UNION ALL
    -- 2 · el DUI: nueve dígitos, mirando sólo los dígitos porque el portal lo
    --     guarda con guion y el otro sistema no
    SELECT c.id, c.name, c.dui, false
      FROM public.customers c
     WHERE length(v_num) = 9
       AND regexp_replace(coalesce(c.dui,''), '\D', '', 'g') = v_num
    UNION ALL
    -- 3 · el NIT
    SELECT c.id, c.name, c.dui, false
      FROM public.customers c
     WHERE length(v_num) >= 9
       AND regexp_replace(coalesce(c.nit,''), '\D', '', 'g') = v_num
    UNION ALL
    -- 4 · el pasaporte: alfanumérico, sin separadores y en mayúscula
    SELECT c.id, c.name, c.dui, false
      FROM public.customers c
     WHERE upper(regexp_replace(coalesce(c.pasaporte,''), '[^A-Za-z0-9]', '', 'g')) = v_doc
  ),
  ok AS (
    -- Una ficha fusionada entra como su principal: el DUI o el código que
    -- quedaron en la deshabilitada no abren sesión en ella, ni hacen que el
    -- mismo DUI en las dos cuente como «dos clientes» y no deje entrar.
    SELECT DISTINCT public.cliente_vigente(cand.id) AS id
      FROM cand
      JOIN public.customers c ON c.id = cand.id
     WHERE
       -- El código entra solo: se lo emite una persona en la caja, es nuestro,
       -- y su largo se eligió para aguantar esto. Si además vino un teléfono no
       -- se exige que coincida — el papel dice «escribí tu código» y quien de
       -- todos modos llenó el campo de arriba no puede quedar afuera por eso.
       cand.por_codigo
       -- Por documento sigue haciendo falta: el DUI de alguien no es un secreto
       -- ni lo emitimos nosotros, así que solo convertiría esto en un detector
       -- de «este DUI es cliente».
       OR (v_hay_tel AND (
             right(regexp_replace(coalesce(c.phone,''),     '\D', '', 'g'), 8) = v_tel
          OR right(regexp_replace(coalesce(c.telefono2,''), '\D', '', 'g'), 8) = v_tel))
  )
  SELECT v.id, v.name, v.dui FROM ok JOIN public.customers v ON v.id = ok.id
   WHERE (SELECT count(*) FROM ok) = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.puntos_cliente_por_dui_y_telefono(p_dui text, p_telefono text)
 RETURNS TABLE(id bigint, name text, dui text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH d AS (SELECT regexp_replace(coalesce(p_dui,''), '\D', '', 'g') v),
       t AS (SELECT right(regexp_replace(coalesce(p_telefono,''), '\D', '', 'g'), 8) v),
  candidatos AS (
    SELECT c.id, c.name, c.dui
    FROM public.customers c, d, t
    WHERE length(d.v) = 9 AND length(t.v) = 8
      AND (SELECT public.telefono_identifica(t2.v) FROM t t2)
      AND regexp_replace(coalesce(c.dui,''), '\D', '', 'g') = d.v
      AND (right(regexp_replace(coalesce(c.phone,''),     '\D', '', 'g'), 8) = t.v
        OR right(regexp_replace(coalesce(c.telefono2,''), '\D', '', 'g'), 8) = t.v)
  )
  SELECT id, name, dui FROM candidatos
  WHERE (SELECT count(*) FROM candidatos) = 1;
$function$;

CREATE OR REPLACE FUNCTION public.app_preregistro_resolver(p_id uuid, p_accion text, p_customer_id bigint DEFAULT NULL::bigint)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_pre public.app_cliente_preregistros%ROWTYPE;
    v_doc text;
    v_coincide boolean;
    v_tel_pre text;
    v_tel_ok boolean := false;
    v_revocadas integer := 0;
BEGIN
    IF NOT (SELECT public.auth_has_module_permission('clientes', 'can_edit')) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_pre FROM public.app_cliente_preregistros WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NO_EXISTE'; END IF;
    IF v_pre.estado <> 'pendiente' THEN RAISE EXCEPTION 'YA_RESUELTO'; END IF;

    IF p_accion = 'descartar' THEN
        UPDATE public.app_cliente_preregistros
           SET estado = 'descartado', resuelto_at = now(), resuelto_por = public.auth_employee_id()
         WHERE id = p_id;
        UPDATE public.app_cliente_sesiones SET revocada_at = now()
         WHERE preregistro_id = p_id AND revocada_at IS NULL;
    ELSIF p_accion = 'vincular' THEN
        v_doc := upper(regexp_replace(coalesce(v_pre.documento, ''), '[^A-Za-z0-9]', '', 'g'));
        v_tel_pre := right(regexp_replace(coalesce(v_pre.telefono, ''), '\D', '', 'g'), 8);

        SELECT v_doc <> '' AND (
                   upper(regexp_replace(coalesce(c.dui, ''), '[^A-Za-z0-9]', '', 'g')) = v_doc
                OR upper(regexp_replace(coalesce(c.nit, ''), '[^A-Za-z0-9]', '', 'g')) = v_doc
                OR upper(regexp_replace(coalesce(c.pasaporte, ''), '[^A-Za-z0-9]', '', 'g')) = v_doc),
               length(v_tel_pre) = 8 AND v_tel_pre IN (
                   right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 8),
                   right(regexp_replace(coalesce(c.telefono2, ''), '\D', '', 'g'), 8))
          INTO v_coincide, v_tel_ok
          FROM public.customers c WHERE c.id = p_customer_id;
        IF NOT coalesce(v_coincide, false) THEN
            RAISE EXCEPTION 'DOCUMENTO_NO_COINCIDE';
        END IF;
        -- Un teléfono compartido por muchas fichas no prueba que sea ella.
        v_tel_ok := coalesce(v_tel_ok, false) AND public.telefono_identifica(v_tel_pre);

        UPDATE public.app_cliente_preregistros
           SET estado = 'vinculado', customer_id = p_customer_id,
               resuelto_at = now(), resuelto_por = public.auth_employee_id()
         WHERE id = p_id;

        IF v_tel_ok THEN
            -- Mismo documento Y mismo teléfono: es la misma persona.
            UPDATE public.app_cliente_sesiones SET customer_id = p_customer_id
             WHERE preregistro_id = p_id AND revocada_at IS NULL;
        ELSE
            -- El teléfono no es de la ficha: nadie demostró ser su dueño.
            -- La sesión no hereda la cuenta; se cierra.
            UPDATE public.app_cliente_sesiones SET revocada_at = now(), push_token = NULL
             WHERE preregistro_id = p_id AND revocada_at IS NULL;
            GET DIAGNOSTICS v_revocadas = ROW_COUNT;
        END IF;
    ELSE
        RAISE EXCEPTION 'ACCION_INVALIDA';
    END IF;

    INSERT INTO public.audit_logs (user_id, action, target_id, details)
    VALUES (public.auth_employee_id(), 'app_preregistro_' || p_accion, p_id::text,
            jsonb_build_object('preregistro_id', p_id, 'customer_id', p_customer_id,
                               'telefono_coincide', CASE WHEN p_accion = 'vincular' THEN v_tel_ok END,
                               'sesiones_revocadas', v_revocadas));
    RETURN json_build_object('ok', true, 'telefono_coincide', CASE WHEN p_accion = 'vincular' THEN v_tel_ok END,
                             'sesiones_revocadas', v_revocadas);
END;
$function$;
