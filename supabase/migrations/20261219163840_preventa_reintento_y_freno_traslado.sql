-- Preventa de reserva (Revisión, 2026-12-19). Partida de la definición viva.
--  · Un reintento reutiliza la fallida de esas mismas reservas en vez de crear
--    otra fila (20 fallidas de 6 reservas: la R-000211 tenía 8).
--  · Freno en el servidor: no se envía a la caja una reserva cuyo traslado no
--    salió (`pedido`/`bodega`) o no está recibido completo (`enviado`, o con
--    unidades por llegar). La caja no tendría la existencia.
--  · El freno contra el doble clic cuenta desde el último movimiento de la
--    preventa, para que una fallida reutilizada también lo tenga.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.preventa_preparar(p_employee uuid, p_reservas bigint[])
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  e public.employees;
  v_branch bigint; v_branch2 bigint; v_customer bigint; v_customer2 bigint; v_n int; v_id bigint; v_erp int;
  v_todas boolean; v_puede boolean; v_ref text;
  v_reusar bigint;
  r record;
BEGIN
  SELECT * INTO e FROM public.employees WHERE id = p_employee AND status = 'ACTIVO';
  IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501'; END IF;
  -- Con turno hoy, sin la entrada marcada no se vende (2026-12-14).
  PERFORM public.asistencia_exigir_entrada(p_employee, 'reserva');
  IF p_reservas IS NULL OR cardinality(p_reservas) = 0 THEN RAISE EXCEPTION 'No se dijo qué reserva.'; END IF;

  PERFORM 1 FROM public.app_reservas WHERE id = ANY (p_reservas) ORDER BY id FOR UPDATE;
  SELECT count(*), min(branch_id), max(branch_id), min(customer_id), max(customer_id)
    INTO v_n, v_branch, v_branch2, v_customer, v_customer2
    FROM public.app_reservas WHERE id = ANY (p_reservas);
  IF v_n <> cardinality(p_reservas) THEN RAISE EXCEPTION 'Una de esas reservas no existe.'; END IF;
  IF v_branch <> v_branch2 THEN RAISE EXCEPTION 'Esas reservas son de sucursales distintas.'; END IF;
  IF v_customer <> v_customer2 THEN RAISE EXCEPTION 'Esas reservas son de clientes distintos.'; END IF;

  SELECT bool_or(rp.can_edit), bool_or(rp.can_edit AND rp.scope = 'ALL')
    INTO v_puede, v_todas
    FROM public.role_permissions rp
   WHERE rp.role_id = ANY (public.roles_efectivos_de(e.id)) AND rp.module_key = 'reservas';
  IF NOT coalesce(v_puede, false) OR NOT (coalesce(v_todas, false) OR coalesce(public.sala_de_apoyo_vigente(e.id)::bigint, e.branch_id::bigint) = v_branch) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  -- `pv_at` es el último movimiento, no el nacimiento: una fallida que se
  -- reintenta vuelve a «enviando» con su fecha vieja, y el freno de 5 minutos
  -- contra el doble clic tiene que contar desde el reintento (2026-12-19).
  FOR r IN SELECT a.*, pv.estado AS pv_estado, pv.externo_ref AS pv_ref,
                  greatest(pv.created_at, pv.updated_at) AS pv_at
             FROM public.app_reservas a LEFT JOIN public.preventas pv ON pv.id = a.preventa_id
            WHERE a.id = ANY (p_reservas) LOOP
    IF r.estado NOT IN ('pendiente', 'lista') THEN
      RAISE EXCEPTION 'La reserva R-% ya no está abierta.', lpad(r.id::text, 6, '0');
    END IF;
    IF r.origen = 'app' AND r.bajo_receta AND r.receta_estado IS DISTINCT FROM 'aprobada' THEN
      RAISE EXCEPTION 'La receta de la reserva R-% todavía no está aprobada.', lpad(r.id::text, 6, '0');
    END IF;
    IF r.producto_id IS NULL OR r.producto_id <= 0 THEN
      RAISE EXCEPTION '«%» no es un producto del catálogo: no se puede mandar a la caja.', r.producto_nombre;
    END IF;
    IF r.pv_estado IN ('viva', 'sin_enlace', 'facturada')
       OR (r.pv_estado = 'enviando' AND r.pv_at > now() - interval '5 minutes') THEN
      RAISE EXCEPTION 'La reserva R-% ya tiene una preventa en la caja%.', lpad(r.id::text, 6, '0'),
        coalesce(' (#' || r.pv_ref || ')', '');
    END IF;
    -- El traslado que trae el producto tiene que estar recibido COMPLETO
    -- (Revisión, 2026-12-19): sin eso la caja no tiene la existencia, el envío
    -- falla con «En la caja hay 0…» y cada intento dejaba otra fallida.
    IF r.traslado_estado IN ('pedido', 'bodega') THEN
      RAISE EXCEPTION 'El traslado de la reserva R-% todavía no sale. Envíala a la caja cuando llegue.',
        lpad(r.id::text, 6, '0');
    END IF;
    IF r.traslado_estado = 'enviado' OR coalesce(r.traslado_por_llegar, 0) > 0 THEN
      RAISE EXCEPTION 'El traslado de la reserva R-% no está recibido completo%. Recíbelo y después envíala a la caja.',
        lpad(r.id::text, 6, '0'),
        CASE WHEN coalesce(r.traslado_por_llegar, 0) > 0 THEN ' (faltan ' || r.traslado_por_llegar || ')' ELSE '' END;
    END IF;
  END LOOP;

  SELECT erp_sucursal_id INTO v_erp FROM public.erp_sucursal_map WHERE branch_id = v_branch AND NOT es_bodega;
  IF v_erp IS NULL THEN RAISE EXCEPTION 'Esa sucursal no factura en la caja.'; END IF;

  -- Un reintento NO crea otra fila (Revisión, 2026-12-19: 20 fallidas de 6
  -- reservas). Si las mismas reservas, del mismo cliente, ya tienen una
  -- preventa fallida que nunca llegó a la caja, ésa vuelve a «enviando». Cada
  -- intento sigue quedando en audit_logs (RESERVA_PREVENTA_FALLIDA).
  SELECT pv.id INTO v_reusar
    FROM public.app_reservas a JOIN public.preventas pv ON pv.id = a.preventa_id
   WHERE a.id = ANY (p_reservas)
     AND pv.estado = 'fallida' AND pv.externo_id IS NULL
     AND pv.origen IS DISTINCT FROM 'directa'
     AND pv.branch_id = v_branch AND pv.customer_id IS NOT DISTINCT FROM v_customer
     AND pv.reservas_ids = (SELECT array_agg(x ORDER BY x) FROM unnest(p_reservas) x)
   GROUP BY pv.id
  HAVING count(*) = cardinality(p_reservas);

  IF v_reusar IS NOT NULL THEN
    UPDATE public.preventas
       SET estado = 'enviando', error = NULL, enviada_por = p_employee, updated_at = now()
     WHERE id = v_reusar AND estado = 'fallida'
    RETURNING id INTO v_id;
  END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.preventas (branch_id, customer_id, reservas_ids, enviada_por)
    VALUES (v_branch, v_customer, (SELECT array_agg(x ORDER BY x) FROM unnest(p_reservas) x), p_employee)
    RETURNING id INTO v_id;
  END IF;
  UPDATE public.app_reservas SET preventa_id = v_id, updated_at = now() WHERE id = ANY (p_reservas);

  SELECT coalesce(min(pedido), 'R-' || lpad(min(id)::text, 6, '0')) INTO v_ref
    FROM public.app_reservas WHERE id = ANY (p_reservas);

  RETURN json_build_object(
    'preventa_id', v_id, 'erp_sucursal', v_erp, 'branch_id', v_branch, 'codigo', v_ref,
    'documento', (SELECT min(documento) FROM public.app_reservas WHERE id = ANY (p_reservas)),
    -- Anticipo que no fue todo en efectivo: al crédito, y se le abona al facturarse (2026-11-23).
    'pago', CASE WHEN EXISTS (SELECT 1 FROM unnest(p_reservas) x WHERE public.reserva_anticipo_va_al_credito(x))
                 THEN 'credito' ELSE 'contado' END,
    'cliente', (SELECT json_build_object('erp_id', c.erp_id, 'name', c.name) FROM public.customers c WHERE c.id = v_customer),
    'vendedor', json_build_object('code', e.code, 'role_id', e.role_id),
    'pagado', (SELECT coalesce(sum(k.pagado), 0) FROM unnest(p_reservas) x, public.reserva_cuenta(x) k),
    'falta_pagar', (SELECT coalesce(sum(k.falta_pagar), 0) FROM unnest(p_reservas) x, public.reserva_cuenta(x) k),
    'renglones', (SELECT json_agg(json_build_object(
        'reserva_id', a.id, 'producto_id', a.producto_id, 'nombre', a.producto_nombre, 'cantidad', a.cantidad,
        'factor', a.factor, 'precio_unitario', a.precio_unitario, 'precio_normal', a.precio_normal,
        'lista_precio', a.lista_precio) ORDER BY a.id)
      FROM public.app_reservas a WHERE a.id = ANY (p_reservas)));
END;
$function$;