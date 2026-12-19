-- Precios por laboratorio, base (2026-12-19). Decisiones del usuario:
--  · margen mínimo: «solo avisa.» → 10 % por defecto, editable; bajo el costo
--    sigue frenando como hoy.
--  · reglas por producto de hoy: «quedan marcados como excepcion a revisar, asi
--    se confirma.» → toda regla por producto nace `por_revisar`; al revisarla
--    se confirma (con motivo) o se alinea a la del laboratorio. Ningún precio
--    cambia en esta migración.
--  · ajuste para competir: «admin puede. recuerda que queda historial de quien
--    hizo que.» → permiso propio `precios_ajuste_competencia` para los 4 cargos
--    de administración más quien ya edita precios; historial append-only con
--    quién (de la sesión, nunca del cliente), cuándo, antes, después y motivo.
SET lock_timeout = '5s';

-- ── Configuración (una fila) ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.precios_config (
  id             smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  margen_minimo  numeric NOT NULL DEFAULT 10 CHECK (margen_minimo >= 0 AND margen_minimo < 100),
  actualizado_por uuid REFERENCES public.employees(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.precios_config (id) VALUES (1) ON CONFLICT DO NOTHING;
ALTER TABLE public.precios_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY precios_config_select ON public.precios_config FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('productos', 'can_view')));

-- ── Excepciones ─────────────────────────────────────────────────────────────
ALTER TABLE public.precio_reglas
  ADD COLUMN IF NOT EXISTS excepcion_estado text
    CHECK (excepcion_estado IN ('por_revisar', 'confirmada')),
  ADD COLUMN IF NOT EXISTS motivo text;
UPDATE public.precio_reglas SET excepcion_estado = 'por_revisar'
 WHERE product_id IS NOT NULL AND excepcion_estado IS NULL;
-- Una regla de laboratorio no es excepción. Una de producto que llega sin
-- estado (la escribe la pantalla de precios o la carga de compras) nace
-- `por_revisar`: no se le pide a quien escribe que lo sepa.
ALTER TABLE public.precio_reglas ADD CONSTRAINT precio_reglas_excepcion_solo_producto
  CHECK (product_id IS NOT NULL OR excepcion_estado IS NULL);
CREATE OR REPLACE FUNCTION public.precio_reglas_estado_por_defecto()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NEW.product_id IS NOT NULL AND NEW.excepcion_estado IS NULL THEN
    NEW.excepcion_estado := 'por_revisar';
  END IF;
  RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.precio_reglas_estado_por_defecto() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER precio_reglas_estado_por_defecto BEFORE INSERT OR UPDATE ON public.precio_reglas
  FOR EACH ROW EXECUTE FUNCTION public.precio_reglas_estado_por_defecto();
-- Confirmar exige motivo.
ALTER TABLE public.precio_reglas ADD CONSTRAINT precio_reglas_confirmada_con_motivo
  CHECK (excepcion_estado IS DISTINCT FROM 'confirmada' OR length(btrim(coalesce(motivo, ''))) >= 3);

-- ── Historial append-only ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.precio_reglas_historial (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  objeto      text   NOT NULL CHECK (objeto IN ('regla', 'config', 'ajuste')),
  objeto_id   bigint,
  laboratorio_id integer,
  product_id  integer,
  accion      text   NOT NULL,
  antes       jsonb,
  despues     jsonb,
  motivo      text,
  por         uuid REFERENCES public.employees(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS precio_reglas_historial_lab_idx ON public.precio_reglas_historial (laboratorio_id, created_at DESC);
CREATE INDEX IF NOT EXISTS precio_reglas_historial_prod_idx ON public.precio_reglas_historial (product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS precio_reglas_historial_por_idx ON public.precio_reglas_historial (por);
ALTER TABLE public.precio_reglas_historial ENABLE ROW LEVEL SECURITY;
CREATE POLICY precio_reglas_historial_select ON public.precio_reglas_historial FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('productos', 'can_view')));

-- Quién: la sesión; si escribe el servidor (edge de precios), la persona que
-- ésta firmó en la fila. Nunca un valor que mande el navegador al historial.
CREATE OR REPLACE FUNCTION public.precio_reglas_anotar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_por uuid := coalesce(public.auth_employee_id(),
                         CASE WHEN TG_OP = 'DELETE' THEN OLD.actualizado_por ELSE NEW.actualizado_por END);
  v_campos text[] := ARRAY['descuento_1', 'vip', 'clinica', 'mayoreo', 'premium', 'excepcion_estado', 'motivo'];
  v_antes jsonb; v_despues jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT jsonb_object_agg(k, v) INTO v_antes FROM jsonb_each(to_jsonb(OLD)) e(k, v) WHERE k = ANY (v_campos);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT jsonb_object_agg(k, v) INTO v_despues FROM jsonb_each(to_jsonb(NEW)) e(k, v) WHERE k = ANY (v_campos);
  END IF;
  IF TG_OP = 'UPDATE' AND v_antes IS NOT DISTINCT FROM v_despues THEN RETURN NEW; END IF;
  INSERT INTO public.precio_reglas_historial (objeto, objeto_id, laboratorio_id, product_id, accion, antes, despues, motivo, por)
  VALUES ('regla', coalesce(NEW.id, OLD.id), coalesce(NEW.laboratorio_id, OLD.laboratorio_id),
          coalesce(NEW.product_id, OLD.product_id),
          CASE TG_OP WHEN 'INSERT' THEN 'crear' WHEN 'DELETE' THEN 'quitar'
               ELSE CASE WHEN NEW.excepcion_estado IS DISTINCT FROM OLD.excepcion_estado
                         THEN 'excepcion_' || coalesce(NEW.excepcion_estado, 'quitada') ELSE 'cambiar' END END,
          v_antes, v_despues, CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.motivo END, v_por);
  RETURN coalesce(NEW, OLD);
END $function$;
REVOKE EXECUTE ON FUNCTION public.precio_reglas_anotar() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER precio_reglas_anotar AFTER INSERT OR UPDATE OR DELETE ON public.precio_reglas
  FOR EACH ROW EXECUTE FUNCTION public.precio_reglas_anotar();

-- ── Ajustes para competir (la campaña la crea la caja; esto es el porqué) ───
CREATE TABLE IF NOT EXISTS public.precio_ajustes (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  laboratorio_id integer REFERENCES public.laboratorios(id),
  productos      integer[] NOT NULL DEFAULT '{}',
  tipo           text NOT NULL CHECK (tipo IN ('%', '$')),
  monto          numeric NOT NULL CHECK (monto > 0),
  desde          date NOT NULL,
  hasta          date NOT NULL CHECK (hasta >= desde),
  motivo         text NOT NULL CHECK (length(btrim(motivo)) >= 3),
  competidor     text,
  precio_competidor numeric,
  descuento_erp_id integer,
  estado         text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente', 'terminado', 'anulado')),
  creado_por     uuid NOT NULL REFERENCES public.employees(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (laboratorio_id IS NOT NULL OR cardinality(productos) > 0)
);
CREATE INDEX IF NOT EXISTS precio_ajustes_lab_idx ON public.precio_ajustes (laboratorio_id);
CREATE INDEX IF NOT EXISTS precio_ajustes_creado_por_idx ON public.precio_ajustes (creado_por);
ALTER TABLE public.precio_ajustes ENABLE ROW LEVEL SECURITY;
CREATE POLICY precio_ajustes_select ON public.precio_ajustes FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('productos', 'can_view')));

-- ── Permiso propio para el ajuste ───────────────────────────────────────────
INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve, scope)
SELECT r, 'precios_ajuste_competencia', true, true, false, 'ALL'
  FROM (SELECT unnest(ARRAY[2, 3, 11, 13]) r
        UNION SELECT role_id FROM public.role_permissions
               WHERE module_key = 'productos_editar_precios' AND can_edit) x
ON CONFLICT (role_id, module_key) DO UPDATE SET can_view = true, can_edit = true, scope = 'ALL';

-- ── Lecturas y escrituras de la pantalla ────────────────────────────────────
-- Por laboratorio y nivel: la regla más común (moda) de sus productos, cuántos
-- la siguen y cuántos no, y la regla del laboratorio si ya está confirmada.
CREATE OR REPLACE FUNCTION public.precio_regla_propuesta(p_laboratorio_id integer DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH pr AS (
      SELECT p.laboratorio_id, r.id, r.product_id, r.excepcion_estado,
             r.descuento_1, r.vip, r.clinica, r.mayoreo, r.premium
        FROM public.precio_reglas r JOIN public.products p ON p.id = r.product_id
       WHERE p.activo AND p.laboratorio_id IS NOT NULL
         AND (p_laboratorio_id IS NULL OR p.laboratorio_id = p_laboratorio_id)
    ), niv AS (
      SELECT laboratorio_id, n.nivel, n.valor
        FROM pr CROSS JOIN LATERAL (VALUES ('descuento_1', descuento_1), ('vip', vip), ('clinica', clinica),
                                           ('mayoreo', mayoreo), ('premium', premium)) n(nivel, valor)
       WHERE n.valor IS NOT NULL
    ), moda AS (
      SELECT DISTINCT ON (laboratorio_id, nivel) laboratorio_id, nivel, valor, count(*) OVER (PARTITION BY laboratorio_id, nivel, valor) siguen
        FROM niv ORDER BY laboratorio_id, nivel, count(*) OVER (PARTITION BY laboratorio_id, nivel, valor) DESC, valor
    ), lab AS (
      SELECT pr.laboratorio_id, count(*) productos,
             count(*) FILTER (WHERE pr.excepcion_estado = 'por_revisar') por_revisar,
             count(*) FILTER (WHERE pr.excepcion_estado = 'confirmada') confirmadas
        FROM pr GROUP BY 1
    )
    SELECT coalesce(json_agg(json_build_object(
      'laboratorio_id', lab.laboratorio_id, 'laboratorio', l.nombre, 'productos', lab.productos,
      'por_revisar', lab.por_revisar, 'confirmadas', lab.confirmadas,
      'propuesta', (SELECT json_object_agg(m.nivel, json_build_object('valor', m.valor, 'siguen', m.siguen))
                      FROM moda m WHERE m.laboratorio_id = lab.laboratorio_id),
      'regla', (SELECT json_build_object('id', r.id, 'descuento_1', r.descuento_1, 'vip', r.vip, 'clinica', r.clinica,
                                         'mayoreo', r.mayoreo, 'premium', r.premium, 'updated_at', r.updated_at)
                  FROM public.precio_reglas r WHERE r.laboratorio_id = lab.laboratorio_id))
      ORDER BY lab.productos DESC), '[]'::json)
      FROM lab LEFT JOIN public.laboratorios l ON l.id = lab.laboratorio_id
  );
END $function$;
REVOKE EXECUTE ON FUNCTION public.precio_regla_propuesta(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.precio_regla_propuesta(integer) TO authenticated, service_role;

-- Confirmar una excepción: se queda con su precio, con motivo y firma.
CREATE OR REPLACE FUNCTION public.precio_excepcion_confirmar(p_regla_id bigint, p_motivo text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
BEGIN
  IF v_yo IS NULL OR NOT (SELECT public.auth_has_module_permission('productos_editar_precios', 'can_edit')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF length(btrim(coalesce(p_motivo, ''))) < 3 THEN
    RETURN json_build_object('ok', false, 'error', 'Escribe por qué este producto lleva otro precio.');
  END IF;
  UPDATE public.precio_reglas
     SET excepcion_estado = 'confirmada', motivo = btrim(p_motivo), actualizado_por = v_yo, updated_at = now()
   WHERE id = p_regla_id AND product_id IS NOT NULL;
  IF NOT FOUND THEN RETURN json_build_object('ok', false, 'error', 'Esa excepción ya no existe.'); END IF;
  RETURN json_build_object('ok', true);
END $function$;
REVOKE EXECUTE ON FUNCTION public.precio_excepcion_confirmar(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.precio_excepcion_confirmar(bigint, text) TO authenticated, service_role;

-- Margen mínimo: sólo avisa. Lo cambia quien edita precios, con historial.
CREATE OR REPLACE FUNCTION public.precios_config_guardar(p_margen_minimo numeric, p_motivo text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id();
  v_antes numeric;
BEGIN
  IF v_yo IS NULL OR NOT (SELECT public.auth_has_module_permission('productos_editar_precios', 'can_edit')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_margen_minimo IS NULL OR p_margen_minimo < 0 OR p_margen_minimo >= 100 THEN
    RETURN json_build_object('ok', false, 'error', 'El margen va de 0 a 99 %.');
  END IF;
  SELECT margen_minimo INTO v_antes FROM public.precios_config WHERE id = 1 FOR UPDATE;
  IF v_antes = p_margen_minimo THEN RETURN json_build_object('ok', true); END IF;
  UPDATE public.precios_config SET margen_minimo = p_margen_minimo, actualizado_por = v_yo, updated_at = now() WHERE id = 1;
  INSERT INTO public.precio_reglas_historial (objeto, objeto_id, accion, antes, despues, motivo, por)
  VALUES ('config', 1, 'cambiar', jsonb_build_object('margen_minimo', v_antes),
          jsonb_build_object('margen_minimo', p_margen_minimo), nullif(btrim(coalesce(p_motivo, '')), ''), v_yo);
  RETURN json_build_object('ok', true);
END $function$;
REVOKE EXECUTE ON FUNCTION public.precios_config_guardar(numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.precios_config_guardar(numeric, text) TO authenticated, service_role;