-- Doble punto por receta médica (2026-12-08).
--
-- Un médico entrega recetarios con un desprendible. El cliente llega con la
-- receta, compra, la caja le quita el desprendible, le anota el número de
-- ticket, y en el portal (Puntos → Receta médica) busca la venta, elige el
-- médico y sube la foto del desprendible. El cliente recibe en ese momento
-- tantos puntos extra como dio la compra: el doble sobre toda la compra.
--
-- Decisiones del usuario (2026-12-08):
--   · los recetarios ya están impresos, todos iguales, sin folio: el control
--     es la foto y que una venta sólo recibe el doble una vez («1 por receta»);
--   · lo asigna cualquiera que atienda (permiso de la pestaña Consulta);
--   · se asigna en el mismo momento: sólo ventas de hoy.
--
-- Cómo entra el extra: un lote `ajuste` con su motivo, igual que
-- `puntos_ajustar` (vence como cualquier otro). No lleva `invoice_id` porque
-- `puntos_lote_una_por_venta` reserva ese lugar para el lote de la venta; la
-- relación vive en `puntos_receta_medica.lote_id`.
--
-- Si la venta se anula, `puntos_anular_venta` quita también el extra (abajo).
SET lock_timeout = '5s';

-- ─── 1 · Los médicos con convenio de recetario ──────────────────────────────
CREATE TABLE IF NOT EXISTS public.puntos_recetario (
  id          bigserial PRIMARY KEY,
  nombre      text NOT NULL CHECK (btrim(nombre) <> ''),
  medico_id   bigint REFERENCES public.medicos(id),
  activo      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.puntos_recetario IS
  'Médicos que entregan recetarios con desprendible de doble punto. medico_id liga al registro de la junta cuando se conoce.';
CREATE INDEX IF NOT EXISTS puntos_recetario_medico_fk ON public.puntos_recetario (medico_id);
ALTER TABLE public.puntos_recetario ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS puntos_recetario_select ON public.puntos_recetario;
CREATE POLICY puntos_recetario_select ON public.puntos_recetario
  FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('puntos_tab_consulta', 'can_view')));
REVOKE ALL ON public.puntos_recetario FROM anon;

-- ─── 2 · Cada receta asignada ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.puntos_receta_medica (
  id            bigserial PRIMARY KEY,
  invoice_id    bigint NOT NULL UNIQUE REFERENCES public.sales_invoices(id) ON DELETE RESTRICT,
  recetario_id  bigint NOT NULL REFERENCES public.puntos_recetario(id),
  customer_id   bigint NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  lote_id       bigint NOT NULL UNIQUE REFERENCES public.puntos_lote(id) ON DELETE RESTRICT,
  puntos        integer NOT NULL CHECK (puntos > 0),
  foto_url      text NOT NULL CHECK (foto_url LIKE '%/recetario-medico/%'),
  branch_id     bigint REFERENCES public.branches(id),
  creado_por    uuid REFERENCES public.employees(id),
  revertida_el  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.puntos_receta_medica IS
  'Doble punto por receta médica: una fila por venta (UNIQUE invoice_id = «1 por receta»). Se escribe sólo por puntos_receta_asignar.';
CREATE INDEX IF NOT EXISTS puntos_receta_medica_recetario_fk ON public.puntos_receta_medica (recetario_id);
CREATE INDEX IF NOT EXISTS puntos_receta_medica_customer_fk ON public.puntos_receta_medica (customer_id);
CREATE INDEX IF NOT EXISTS puntos_receta_medica_branch_fk ON public.puntos_receta_medica (branch_id);
CREATE INDEX IF NOT EXISTS puntos_receta_medica_created ON public.puntos_receta_medica (created_at DESC);
ALTER TABLE public.puntos_receta_medica ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS puntos_receta_medica_select ON public.puntos_receta_medica;
CREATE POLICY puntos_receta_medica_select ON public.puntos_receta_medica
  FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('puntos_tab_consulta', 'can_view')));
REVOKE ALL ON public.puntos_receta_medica FROM anon;
-- Sin el GRANT la policy no alcanza: las tablas nuevas no heredan lectura.
GRANT SELECT ON public.puntos_recetario, public.puntos_receta_medica TO authenticated;

-- ─── 3 · El bucket de las fotos ─────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('recetario-medico', 'recetario-medico', false, 10485760,
        ARRAY['image/jpeg','image/png','image/webp','image/heic'])
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS recetario_medico_insert ON storage.objects;
CREATE POLICY recetario_medico_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'recetario-medico'
              AND (SELECT public.auth_has_module_permission('puntos_tab_consulta', 'can_view')));
DROP POLICY IF EXISTS recetario_medico_select ON storage.objects;
CREATE POLICY recetario_medico_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'recetario-medico'
         AND (SELECT public.auth_has_module_permission('puntos_tab_consulta', 'can_view')));

-- ─── 4 · Buscar la venta por el número del ticket ───────────────────────────
-- Sólo ventas de HOY (se asigna en el momento). El número no es único entre
-- sucursales: la lista trae la sucursal y la propia va primero.
CREATE OR REPLACE FUNCTION public.puntos_receta_buscar(p_numero text)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_num  text := ltrim(regexp_replace(coalesce(p_numero, ''), '\D', '', 'g'), '0');
  v_hoy  date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_mia  bigint := (SELECT public.auth_employee_branch_id());
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('puntos_tab_consulta', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes permiso para asignar el doble punto.' USING ERRCODE = '42501';
  END IF;
  IF v_num = '' THEN RETURN '[]'::json; END IF;

  RETURN coalesce((
    SELECT json_agg(to_json(t) ORDER BY t.es_mia DESC, t.hora DESC)
      FROM (
        SELECT si.id AS invoice_id, si.correlativo, si.tipo_documento, si.hora, si.total,
               si.branch_id, b.name AS sucursal, (si.branch_id = v_mia) AS es_mia,
               si.customer_id, c.name AS cliente,
               l.puntos AS puntos_venta,
               rm.id IS NOT NULL AS ya_asignada,
               CASE
                 WHEN NOT public.venta_valida(si.estado) THEN 'La venta está anulada.'
                 WHEN rm.id IS NOT NULL THEN 'Esta venta ya recibió el doble punto.'
                 WHEN si.customer_id IS NULL THEN 'La venta no tiene cliente. Sin cliente no hay puntos.'
                 WHEN l.id IS NULL THEN 'Los puntos de esta venta todavía no entran. Intenta en un minuto. Si sigue igual, el cliente no acumula puntos.'
                 ELSE NULL
               END AS no_se_puede
          FROM public.sales_invoices si
          LEFT JOIN public.branches b ON b.id = si.branch_id
          LEFT JOIN public.customers c ON c.id = si.customer_id
          LEFT JOIN public.puntos_lote l ON l.invoice_id = si.id
          LEFT JOIN public.puntos_receta_medica rm ON rm.invoice_id = si.id
         WHERE si.fecha = v_hoy
           AND ltrim(regexp_replace(split_part(si.correlativo, '_', 1), '\D', '', 'g'), '0') = v_num
         LIMIT 20
      ) t
  ), '[]'::json);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.puntos_receta_buscar(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_receta_buscar(text) TO authenticated, service_role;

-- ─── 5 · Asignar el doble punto ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.puntos_receta_asignar(
  p_invoice_id bigint, p_recetario_id bigint, p_foto_url text
) RETURNS json LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_quien  uuid := public.auth_employee_id();
  v_hoy    date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  si       record;
  l        record;
  v_rec    record;
  v_lote   bigint;
  v_saldo  integer;
  v_id     bigint;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('puntos_tab_consulta', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes permiso para asignar el doble punto.' USING ERRCODE = '42501';
  END IF;
  IF public.puntos_fuente() <> 'portal' THEN
    RAISE EXCEPTION 'El programa de puntos no está activo en el portal.';
  END IF;
  IF nullif(btrim(coalesce(p_foto_url, '')), '') IS NULL OR p_foto_url NOT LIKE '%/recetario-medico/%' THEN
    RAISE EXCEPTION 'Falta la foto del desprendible.';
  END IF;

  SELECT * INTO v_rec FROM public.puntos_recetario WHERE id = p_recetario_id AND activo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Elige el médico de la receta.'; END IF;

  SELECT * INTO si FROM public.sales_invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró la venta.'; END IF;
  IF si.fecha <> v_hoy THEN
    RAISE EXCEPTION 'El doble punto se asigna el mismo día de la compra.';
  END IF;
  IF NOT public.venta_valida(si.estado) THEN RAISE EXCEPTION 'La venta está anulada.'; END IF;

  -- El lote de la venta, tomado: si la anulación corre a la vez, una espera a la otra.
  SELECT * INTO l FROM public.puntos_lote WHERE invoice_id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Los puntos de esta venta todavía no entran. Intenta en un minuto.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.puntos_receta_medica WHERE invoice_id = p_invoice_id) THEN
    RAISE EXCEPTION 'Esta venta ya recibió el doble punto.';
  END IF;

  INSERT INTO public.puntos_cuenta (customer_id) VALUES (l.customer_id) ON CONFLICT (customer_id) DO NOTHING;
  SELECT saldo INTO v_saldo FROM public.puntos_cuenta WHERE customer_id = l.customer_id FOR UPDATE;

  INSERT INTO public.puntos_lote (customer_id, origen, puntos, restantes, ganado_el, vence_el, motivo, creado_por, sucursal)
  VALUES (l.customer_id, 'ajuste', l.puntos, l.puntos, v_hoy, public.puntos_vence_el(v_hoy),
          format('Doble punto por receta médica · %s · %s', v_rec.nombre, si.correlativo),
          v_quien, l.sucursal)
  RETURNING id INTO v_lote;

  UPDATE public.puntos_cuenta
     SET saldo = saldo + l.puntos, ganados = ganados + l.puntos, updated_at = now()
   WHERE customer_id = l.customer_id;

  INSERT INTO public.puntos_receta_medica
    (invoice_id, recetario_id, customer_id, lote_id, puntos, foto_url, branch_id, creado_por)
  VALUES (p_invoice_id, p_recetario_id, l.customer_id, v_lote, l.puntos, btrim(p_foto_url),
          si.branch_id, v_quien)
  RETURNING id INTO v_id;

  SELECT saldo INTO v_saldo FROM public.puntos_cuenta WHERE customer_id = l.customer_id;
  RETURN json_build_object('ok', true, 'id', v_id, 'puntos', l.puntos, 'saldo', v_saldo);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.puntos_receta_asignar(bigint, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_receta_asignar(bigint, bigint, text) TO authenticated, service_role;

-- ─── 6 · La lista para el control ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.puntos_receta_lista(p_desde date, p_hasta date)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('puntos_tab_consulta', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes permiso para ver las recetas.' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT json_agg(to_json(t) ORDER BY t.created_at DESC)
      FROM (
        SELECT rm.id, rm.created_at, rm.invoice_id, si.correlativo, si.total,
               rm.branch_id, b.name AS sucursal,
               rm.recetario_id, pr.nombre AS medico,
               rm.customer_id, c.name AS cliente,
               rm.puntos, rm.foto_url, rm.revertida_el,
               rm.creado_por, e.name AS asignado_por
          FROM public.puntos_receta_medica rm
          JOIN public.sales_invoices si ON si.id = rm.invoice_id
          JOIN public.puntos_recetario pr ON pr.id = rm.recetario_id
          LEFT JOIN public.branches b ON b.id = rm.branch_id
          LEFT JOIN public.customers c ON c.id = rm.customer_id
          LEFT JOIN public.employees e ON e.id = rm.creado_por
         WHERE (rm.created_at AT TIME ZONE 'America/El_Salvador')::date BETWEEN p_desde AND p_hasta
      ) t
  ), '[]'::json);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.puntos_receta_lista(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_receta_lista(date, date) TO authenticated, service_role;

-- ─── 7 · Quitar el extra cuando la venta se anula ───────────────────────────
-- La misma cuenta que `puntos_anular_venta` hace con el lote de la venta: lo
-- que queda del lote, y si ya se gastó, de sus otros puntos; lo que no alcanza
-- queda anotado en el motivo.
CREATE OR REPLACE FUNCTION public.puntos_receta_revertir(p_invoice_id bigint)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  rm record; l record; v_salida bigint;
  v_propios integer; v_otros integer; v_falta integer; v_saldo integer;
BEGIN
  SELECT * INTO rm FROM public.puntos_receta_medica
   WHERE invoice_id = p_invoice_id AND revertida_el IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN json_build_object('accion', 'ninguna'); END IF;

  SELECT * INTO l FROM public.puntos_lote WHERE id = rm.lote_id FOR UPDATE;
  SELECT saldo INTO v_saldo FROM public.puntos_cuenta WHERE customer_id = l.customer_id FOR UPDATE;
  v_saldo := coalesce(v_saldo, 0);
  v_propios := l.restantes;
  v_otros := least(l.puntos - v_propios, greatest(v_saldo - v_propios, 0));
  v_falta := l.puntos - v_propios - v_otros;

  IF v_propios + v_otros > 0 THEN
    INSERT INTO public.puntos_salida (customer_id, tipo, puntos, sucursal, motivo)
    VALUES (l.customer_id, 'ajuste', v_propios + v_otros, l.sucursal,
            'compra anulada: se quita el doble punto por receta médica'
            || CASE WHEN v_falta > 0 THEN format(' · faltaron %s', v_falta) ELSE '' END)
    RETURNING id INTO v_salida;
    IF v_propios > 0 THEN
      UPDATE public.puntos_lote SET restantes = 0 WHERE id = l.id;
      INSERT INTO public.puntos_salida_lote (salida_id, lote_id, puntos) VALUES (v_salida, l.id, v_propios);
    END IF;
    IF v_otros > 0 AND public.puntos_consumir(l.customer_id, v_otros, v_salida) <> v_otros THEN
      RAISE EXCEPTION 'El libro no cuadra al quitar el doble punto de la venta %', p_invoice_id;
    END IF;
    UPDATE public.puntos_cuenta
       SET saldo = saldo - (v_propios + v_otros), usados = usados + (v_propios + v_otros), updated_at = now()
     WHERE customer_id = l.customer_id;
  END IF;

  UPDATE public.puntos_receta_medica SET revertida_el = now() WHERE id = rm.id;
  RETURN json_build_object('accion', 'revertida', 'se_quitaron', v_propios + v_otros, 'no_recuperados', v_falta);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.puntos_receta_revertir(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.puntos_receta_revertir(bigint) TO service_role;

-- ─── 8 · puntos_anular_venta quita también el extra ─────────────────────────
-- Definición VIVA del 2026-12-08 (pg_get_functiondef), con una sola línea
-- nueva: el PERFORM antes del RETURN final. Va después de la parte simulada,
-- así que simular sigue sin escribir nada.
CREATE OR REPLACE FUNCTION public.puntos_anular_venta(p_invoice_id bigint, p_simular boolean DEFAULT true)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  l record; v_salida bigint;
  v_propios integer;   -- lo que queda en el lote de ESA compra
  v_otros integer := 0;  -- lo que se toma de otras compras
  v_saldo integer;
  v_falta integer;
  v_doc text;
  v_motivo text;
BEGIN
  SELECT * INTO l FROM public.puntos_lote WHERE invoice_id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN json_build_object('ok', true, 'accion', 'ninguna', 'motivo', 'esa venta nunca dio puntos en el portal');
  END IF;

  -- La cuenta tomada: el saldo que se lee es el que se descuenta.
  SELECT saldo INTO v_saldo FROM public.puntos_cuenta WHERE customer_id = l.customer_id FOR UPDATE;
  v_saldo := coalesce(v_saldo, 0);
  v_propios := l.restantes;
  v_otros := least(l.puntos - v_propios, greatest(v_saldo - v_propios, 0));
  v_falta := l.puntos - v_propios - v_otros;

  IF p_simular THEN
    RETURN json_build_object('simulado', true, 'ok', true, 'dio', l.puntos,
                             'se_quitan', v_propios + v_otros, 'de_otras_compras', v_otros,
                             'ya_gastados', v_falta);
  END IF;

  IF v_propios + v_otros > 0 THEN
    SELECT correlativo INTO v_doc FROM public.sales_invoices WHERE id = p_invoice_id;
    v_motivo := 'compra anulada' || coalesce(' · ' || v_doc, '')
      || CASE WHEN v_otros > 0 THEN ' · sus puntos ya se habían usado; se tomaron de sus otros puntos' ELSE '' END
      || CASE WHEN v_falta > 0 THEN format(' · faltaron %s', v_falta) ELSE '' END;

    INSERT INTO public.puntos_salida (customer_id, tipo, puntos, invoice_id, sucursal, motivo)
    VALUES (l.customer_id, 'anulacion', v_propios + v_otros, p_invoice_id, l.sucursal, v_motivo)
    RETURNING id INTO v_salida;

    IF v_propios > 0 THEN
      UPDATE public.puntos_lote SET restantes = 0 WHERE id = l.id;
      INSERT INTO public.puntos_salida_lote (salida_id, lote_id, puntos) VALUES (v_salida, l.id, v_propios);
    END IF;
    IF v_otros > 0 THEN
      -- De las otras compras, las más viejas primero (el lote propio ya está en 0).
      IF public.puntos_consumir(l.customer_id, v_otros, v_salida) <> v_otros THEN
        RAISE EXCEPTION 'El libro no cuadra al anular la venta %', p_invoice_id;
      END IF;
    END IF;

    UPDATE public.puntos_cuenta
       SET saldo = saldo - (v_propios + v_otros), usados = usados + (v_propios + v_otros), updated_at = now()
     WHERE customer_id = l.customer_id;
  END IF;

  -- Lo que ni con sus otros puntos alcanzó: queda a la vista en Avisos. Es
  -- además la marca de «ya procesada» para el barrido cuando no se quitó nada.
  IF v_falta > 0 THEN
    INSERT INTO public.puntos_anulacion_gastada (invoice_id, customer_id, sucursal, dio, no_recuperados)
    VALUES (p_invoice_id, l.customer_id, l.sucursal, l.puntos, v_falta)
    ON CONFLICT (invoice_id) DO NOTHING;
  END IF;

  -- El doble punto por receta médica de esta venta, si lo tuvo (2026-12-08).
  PERFORM public.puntos_receta_revertir(p_invoice_id);

  RETURN json_build_object('ok', true,
    'accion', CASE WHEN v_falta = 0 THEN 'retirados enteros'
                   WHEN v_propios + v_otros = 0 THEN 'no tenía puntos para quitar'
                   ELSE 'retirados en parte' END,
    'dio', l.puntos, 'se_quitaron', v_propios + v_otros, 'de_otras_compras', v_otros,
    'no_recuperados', v_falta);
END;
$function$;
