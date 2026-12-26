SET lock_timeout = '5s';

-- Conteo por zonas, parte 13 (2026-12-24): un inventario inicial dice de qué
-- sucursal es. Se puede abrir sin sucursal y ponerla después; sin este paso
-- no se podría aprobar nunca (SUCURSAL_SIN_PREPARAR).

-- Una sucursal tiene un solo inventario inicial.
CREATE UNIQUE INDEX inventario_inicial_una_por_sucursal ON public.inventario_inicial (branch_id) WHERE branch_id IS NOT NULL;

-- Por qué una sucursal no puede recibirlo; null = sí puede. La aprobación vuelve
-- a revisar lo mismo. Que falte el mapa no impide elegirla: impide aprobar.
CREATE FUNCTION public.inventario_inicial_por_que_no(p_branch_id bigint, p_id bigint DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM branches b WHERE b.id = p_branch_id AND b.type IS DISTINCT FROM 'ADMINISTRATIVA') THEN 'SUCURSAL_NO_VALIDA'
    WHEN EXISTS (SELECT 1 FROM inventario_inicial i WHERE i.branch_id = p_branch_id AND i.id IS DISTINCT FROM p_id) THEN 'SUCURSAL_YA_TIENE_INVENTARIO'
    WHEN EXISTS (SELECT 1 FROM inventory v JOIN erp_sucursal_map m ON m.erp_sucursal_id = v.erp_sucursal_id WHERE m.branch_id = p_branch_id AND v.cantidad > 0) THEN 'SUCURSAL_CON_EXISTENCIA'
    WHEN EXISTS (SELECT 1 FROM conteos_inventario c WHERE c.branch_id = p_branch_id AND (c.status <> 'CERRADO' OR c.caja_estado = 'EN_COLA')) THEN 'CONTEO_POR_APLICAR_EN_SUCURSAL'
  END;
$$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_por_que_no(bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_por_que_no(bigint, bigint) TO service_role;

-- Las que se pueden elegir. `lista` = ya puede recibir existencia.
CREATE FUNCTION public.inventario_inicial_sucursales(p_id bigint DEFAULT NULL) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  RETURN (SELECT coalesce(json_agg(json_build_object('id', b.id, 'nombre', b.name,
                 'lista', EXISTS (SELECT 1 FROM erp_sucursal_map m WHERE m.branch_id = b.id)) ORDER BY b.name), '[]'::json)
            FROM branches b WHERE inventario_inicial_por_que_no(b.id, p_id) IS NULL);
END $$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_sucursales(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_sucursales(bigint) TO authenticated, service_role;

-- Ponerla, cambiarla o quitarla (null) mientras no esté aprobado.
CREATE FUNCTION public.inventario_inicial_poner_sucursal(p_id bigint, p_branch_id bigint) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE v inventario_inicial; v_no text;
BEGIN
  IF NOT inventario_inicial_dirige() THEN RAISE EXCEPTION 'SIN_PERMISO'; END IF;
  SELECT * INTO v FROM inventario_inicial WHERE id = p_id FOR UPDATE;
  IF v.id IS NULL THEN RAISE EXCEPTION 'INVENTARIO_NO_EXISTE'; END IF;
  IF v.estado = 'APROBADO' THEN RAISE EXCEPTION 'INVENTARIO_APROBADO'; END IF;
  IF p_branch_id IS NOT NULL THEN
    v_no := inventario_inicial_por_que_no(p_branch_id, p_id);
    IF v_no IS NOT NULL THEN RAISE EXCEPTION '%', v_no; END IF;
  END IF;
  IF v.branch_id IS DISTINCT FROM p_branch_id THEN
    BEGIN
      UPDATE inventario_inicial SET branch_id = p_branch_id WHERE id = p_id;
    EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'SUCURSAL_YA_TIENE_INVENTARIO';
    END;
    INSERT INTO audit_logs (user_id, action, target_id, details, source)
    VALUES (auth_employee_id(), 'INVENTARIO_INICIAL_SUCURSAL', p_id::text, jsonb_build_object('antes', v.branch_id, 'branch_id', p_branch_id), 'ADMIN_PANEL');
  END IF;
  RETURN json_build_object('ok', true, 'branch_id', p_branch_id,
                           'lista', EXISTS (SELECT 1 FROM erp_sucursal_map m WHERE m.branch_id = p_branch_id));
END $$;
REVOKE EXECUTE ON FUNCTION public.inventario_inicial_poner_sucursal(bigint, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_inicial_poner_sucursal(bigint, bigint) TO authenticated, service_role;

-- Abrir con sucursal pasa por la misma revisión. Sin sucursal, igual que siempre.
DO $m$
DECLARE v text := pg_get_functiondef('public.inventario_inicial_abrir(text,bigint)'::regprocedure); a text := $a$  INSERT INTO inventario_inicial (nombre, branch_id, abierto_por)$a$;
BEGIN
  IF (length(v) - length(replace(v, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'inventario_inicial_abrir cambió'; END IF;
  EXECUTE replace(v, a, $b$  IF p_branch_id IS NOT NULL AND inventario_inicial_por_que_no(p_branch_id) IS NOT NULL THEN RAISE EXCEPTION '%', inventario_inicial_por_que_no(p_branch_id); END IF;
$b$ || a);
END $m$;
NOTIFY pgrst, 'reload schema';
