-- El Promerica de tarjeta que falta registrar (Salud 1, 2 y 3) sale del voucher.
-- Va DESPUÉS de 20261223213126. No toca tablas: dos funciones nuevas.
SET lock_timeout = '5s';

-- El voucher de compra del Promerica trae el número de servicios de la sucursal,
-- el de tarjeta (6____001) y otra vez el de tarjeta como 0050 + sus cinco
-- primeros dígitos (medido en 14 vouchers). Con las tres señas va «confirmado».
-- Más de uno posible, o el de servicios de otra sucursal: NULL, no se adivina.
CREATE OR REPLACE FUNCTION public.caja_promerica_del_voucher(p_lectura jsonb, p_branch_id bigint)
 RETURNS json LANGUAGE sql STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH n AS (
    SELECT DISTINCT btrim(x) AS x FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(p_lectura -> 'leido' -> 'numeros_del_papel') = 'array'
           THEN p_lectura -> 'leido' -> 'numeros_del_papel' ELSE '[]'::jsonb END) x
  ), servicios AS (
    SELECT t.terminal FROM public.caja_terminales_pos t
     WHERE t.branch_id = p_branch_id AND t.uso = 'corresponsal' AND t.entidad = 'PROMERICA'
       AND NOT EXISTS (SELECT 1 FROM public.caja_terminales_pos o
                        WHERE o.branch_id = p_branch_id AND o.uso = 'tarjeta' AND o.entidad = 'PROMERICA')
  ), candidatos AS (
    SELECT n.x, EXISTS (SELECT 1 FROM n m WHERE m.x = '0050' || left(n.x, 5)) AS repetido
      FROM n
     WHERE n.x ~ '^6\d{4}001$'
       AND NOT EXISTS (SELECT 1 FROM public.caja_terminales_pos t
                        WHERE public.caja_huella_de_terminal(t.terminal) = public.caja_huella_de_terminal(n.x))
  ), elegidos AS (
    SELECT * FROM candidatos WHERE repetido OR NOT EXISTS (SELECT 1 FROM candidatos WHERE repetido)
  )
  SELECT CASE WHEN count(*) = 1 AND EXISTS (SELECT 1 FROM servicios)
               AND NOT EXISTS (SELECT 1 FROM n JOIN public.caja_terminales_pos t ON t.terminal = n.x
                                WHERE t.uso = 'corresponsal' AND t.branch_id <> p_branch_id)
              THEN json_build_object('terminal', min(x), 'entidad', 'PROMERICA', 'branch_id', p_branch_id,
                     'confirmado', bool_and(repetido) AND EXISTS (SELECT 1 FROM n JOIN servicios s ON s.terminal = n.x)) END
    FROM elegidos;
$function$;
REVOKE EXECUTE ON FUNCTION public.caja_promerica_del_voucher(jsonb, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.caja_promerica_del_voucher(jsonb, bigint) TO service_role;

-- Tras un cobro terminado: si DOS ventas cobradas de la sucursal, con boletas
-- distintas, traen el mismo número confirmado por el papel, queda registrado.
-- La marca «confirmado» la pone `preventa-caja` sólo si la lectura está firmada.
CREATE OR REPLACE FUNCTION public.registrar_promerica_del_voucher(p_preventa_id bigint)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_cobro record; v_otra record; v_num text; v_ventas bigint[]; v_boletas int; v_id public.caja_terminales_pos.id%TYPE;
BEGIN
  SELECT c.branch_id, c.empleado_id, c.pago, c.detalle INTO v_cobro
    FROM public.cobro_kiosco_cobros c WHERE c.preventa_id = p_preventa_id AND c.estado = 'finalizada';
  IF NOT FOUND THEN RETURN jsonb_build_object('registrado', false, 'motivo', 'sin_cobro'); END IF;

  SELECT min(d ->> 'terminal') INTO v_num
    FROM (SELECT v_cobro.detalle AS d WHERE v_cobro.pago = 'tarjeta'
          UNION ALL
          SELECT m -> 'detalle' FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(v_cobro.detalle -> 'mixto') = 'array' THEN v_cobro.detalle -> 'mixto' ELSE '[]'::jsonb END) m
           WHERE m ->> 'pago' = 'tarjeta') x
   WHERE d -> 'voucher' ->> 'pos_confirmado' = 'true';
  IF v_num IS NULL OR v_num !~ '^6\d{4}001$' THEN RETURN jsonb_build_object('registrado', false, 'motivo', 'sin_confirmar'); END IF;

  -- El mismo número en otra sucursal, registrado o en sus ventas: no se registra
  -- y queda anotado para revisarlo en Mantenimiento.
  SELECT b.id, b.name INTO v_otra FROM public.branches b
   WHERE b.id <> v_cobro.branch_id
     AND (EXISTS (SELECT 1 FROM public.caja_terminales_pos t WHERE t.branch_id = b.id AND t.terminal = v_num)
       OR EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros c WHERE c.branch_id = b.id AND c.estado = 'finalizada'
                   AND ((c.pago = 'tarjeta' AND c.detalle @> jsonb_build_object('terminal', v_num, 'voucher', jsonb_build_object('pos_confirmado', true)))
                     OR c.detalle @> jsonb_build_object('mixto', jsonb_build_array(jsonb_build_object('pago', 'tarjeta', 'detalle',
                          jsonb_build_object('terminal', v_num, 'voucher', jsonb_build_object('pos_confirmado', true))))))))
   ORDER BY b.id LIMIT 1;
  IF FOUND THEN
    INSERT INTO public.audit_logs (user_id, action, target_id, details, source, severity)
    VALUES (v_cobro.empleado_id, 'POS_TARJETA_POR_REVISAR', v_cobro.branch_id::text,
            jsonb_build_object('terminal', v_num, 'entidad', 'PROMERICA', 'tambien_en', v_otra.id, 'preventa', p_preventa_id), 'SYSTEM', 'WARNING');
    RETURN jsonb_build_object('registrado', false, 'motivo', 'en_otra_sucursal', 'terminal', v_num, 'sucursal', v_otra.name);
  END IF;

  -- Falta el de tarjeta y la sucursal tiene Promerica de servicios.
  IF NOT EXISTS (SELECT 1 FROM public.caja_terminales_pos WHERE branch_id = v_cobro.branch_id AND uso = 'corresponsal' AND entidad = 'PROMERICA')
     OR EXISTS (SELECT 1 FROM public.caja_terminales_pos WHERE branch_id = v_cobro.branch_id AND uso = 'tarjeta' AND entidad = 'PROMERICA')
     OR EXISTS (SELECT 1 FROM public.caja_terminales_pos WHERE public.caja_huella_de_terminal(terminal) = public.caja_huella_de_terminal(v_num)) THEN
    RETURN jsonb_build_object('registrado', false, 'motivo', 'no_falta');
  END IF;

  SELECT array_agg(DISTINCT p ORDER BY p), count(DISTINCT d ->> 'boleta') INTO v_ventas, v_boletas
    FROM (SELECT c.preventa_id AS p, c.detalle AS d FROM public.cobro_kiosco_cobros c
           WHERE c.branch_id = v_cobro.branch_id AND c.estado = 'finalizada' AND c.pago = 'tarjeta'
          UNION ALL
          SELECT c.preventa_id, m -> 'detalle' FROM public.cobro_kiosco_cobros c
            CROSS JOIN LATERAL jsonb_array_elements(
              CASE WHEN jsonb_typeof(c.detalle -> 'mixto') = 'array' THEN c.detalle -> 'mixto' ELSE '[]'::jsonb END) m
           WHERE c.branch_id = v_cobro.branch_id AND c.estado = 'finalizada' AND m ->> 'pago' = 'tarjeta') x
   WHERE d ->> 'terminal' = v_num AND d -> 'voucher' ->> 'pos_confirmado' = 'true';
  IF coalesce(cardinality(v_ventas), 0) < 2 OR v_boletas < 2 THEN
    RETURN jsonb_build_object('registrado', false, 'motivo', 'falta_otra_venta', 'terminal', v_num);
  END IF;

  INSERT INTO public.caja_terminales_pos (terminal, branch_id, entidad, uso)
  VALUES (v_num, v_cobro.branch_id, 'PROMERICA', 'tarjeta')
  ON CONFLICT (terminal) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN jsonb_build_object('registrado', false, 'motivo', 'no_falta'); END IF;
  INSERT INTO public.audit_logs (user_id, action, target_id, details, source)
  VALUES (v_cobro.empleado_id, 'POS_TARJETA_AGREGADO', v_cobro.branch_id::text,
          jsonb_build_object('terminal', v_num, 'entidad', 'PROMERICA', 'solo', true, 'preventas', to_jsonb(v_ventas)), 'SYSTEM');
  RETURN jsonb_build_object('registrado', true, 'terminal', v_num);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.registrar_promerica_del_voucher(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_promerica_del_voucher(bigint) TO service_role;
