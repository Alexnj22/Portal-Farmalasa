-- Doble punto por receta médica, segunda vuelta (2026-12-08, pedido del usuario).
--
-- En vez de escribir el número del ticket, la caja ve la LISTA de las ventas
-- de hoy de su sucursal y elige una; la foto es de la receta con el
-- desprendible. Por ahora sólo en La Popular: el recetario lleva la sucursal
-- donde vale (`puntos_recetario.branch_id`) y la base rechaza otra.
--
-- `puntos_receta_buscar` (la búsqueda por número) se retira: nadie la llama.
SET lock_timeout = '5s';

ALTER TABLE public.puntos_recetario ADD COLUMN IF NOT EXISTS branch_id bigint REFERENCES public.branches(id);
COMMENT ON COLUMN public.puntos_recetario.branch_id IS
  'Sucursal donde vale el recetario: sólo sus ventas reciben el doble punto. NULL = todas.';
CREATE INDEX IF NOT EXISTS puntos_recetario_branch_fk ON public.puntos_recetario (branch_id);

-- El Dr. Mancía atiende en Agua Caliente: vale en La Popular.
UPDATE public.puntos_recetario SET branch_id = b.id
  FROM public.branches b
 WHERE b.name = 'La Popular' AND puntos_recetario.branch_id IS NULL
   AND puntos_recetario.nombre ILIKE '%Mancía%';

-- ─── Las ventas de hoy de una sucursal ──────────────────────────────────────
-- Sin sucursal, la de quien pregunta. Otra sucursal, sólo administración
-- (`puntos_ajustar`). La más nueva primero, con el motivo si no se puede.
CREATE OR REPLACE FUNCTION public.puntos_receta_ventas(p_branch_id bigint DEFAULT NULL)
RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_hoy  date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_mia  bigint := (SELECT public.auth_employee_branch_id());
  v_sala bigint := coalesce(p_branch_id, v_mia);
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('puntos_tab_consulta', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes permiso para asignar el doble punto.' USING ERRCODE = '42501';
  END IF;
  IF v_sala IS DISTINCT FROM v_mia
     AND NOT (SELECT public.auth_has_module_permission('puntos_ajustar', 'can_view')) THEN
    RAISE EXCEPTION 'Sólo puedes ver las ventas de tu sucursal.' USING ERRCODE = '42501';
  END IF;
  IF v_sala IS NULL THEN RETURN '[]'::json; END IF;

  RETURN coalesce((
    SELECT json_agg(to_json(t) ORDER BY t.hora DESC, t.invoice_id DESC)
      FROM (
        SELECT si.id AS invoice_id, si.correlativo, si.tipo_documento, si.hora, si.total,
               si.branch_id, si.customer_id, c.name AS cliente,
               l.puntos AS puntos_venta,
               rm.id IS NOT NULL AS ya_asignada,
               CASE
                 WHEN NOT public.venta_valida(si.estado) THEN 'Venta anulada'
                 WHEN rm.id IS NOT NULL THEN 'Ya recibió el doble punto'
                 WHEN si.customer_id IS NULL THEN 'Sin cliente'
                 WHEN l.id IS NULL THEN 'Sin puntos todavía'
                 ELSE NULL
               END AS no_se_puede
          FROM public.sales_invoices si
          LEFT JOIN public.customers c ON c.id = si.customer_id
          LEFT JOIN public.puntos_lote l ON l.invoice_id = si.id
          LEFT JOIN public.puntos_receta_medica rm ON rm.invoice_id = si.id
         WHERE si.fecha = v_hoy AND si.branch_id = v_sala
      ) t
  ), '[]'::json);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.puntos_receta_ventas(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_receta_ventas(bigint) TO authenticated, service_role;

-- ─── Asignar: el médico vale en su sucursal ─────────────────────────────────
-- Definición viva (20261208161835) con una guarda nueva tras leer la venta.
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
    RAISE EXCEPTION 'Falta la foto de la receta.';
  END IF;

  SELECT * INTO v_rec FROM public.puntos_recetario WHERE id = p_recetario_id AND activo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Elige el médico de la receta.'; END IF;

  SELECT * INTO si FROM public.sales_invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró la venta.'; END IF;
  -- El recetario vale en su sucursal (2026-12-08: por ahora La Popular).
  IF v_rec.branch_id IS NOT NULL AND v_rec.branch_id IS DISTINCT FROM si.branch_id THEN
    RAISE EXCEPTION 'El doble punto de este médico sólo vale en %.',
      coalesce((SELECT name FROM public.branches WHERE id = v_rec.branch_id), 'su sucursal');
  END IF;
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

DROP FUNCTION IF EXISTS public.puntos_receta_buscar(text);
