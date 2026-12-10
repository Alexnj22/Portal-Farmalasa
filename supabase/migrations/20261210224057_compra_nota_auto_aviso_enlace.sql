SET lock_timeout = '5s';

-- El aviso de la nota de crédito automática abre la pestaña «Productos
-- erróneos» de Cargar compra (`?tab=erroneos`, como la lee usePestanaEnUrl).
CREATE OR REPLACE FUNCTION public.compra_nota_auto_cerrar(p_doc bigint, p_estado text, p_detalle text, p_quien uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_e jsonb;
  v_salieron integer; v_faltan integer;
  v_lista text; v_num text; v_titulo text; v_cuerpo text;
  v_gente uuid[];
BEGIN
  UPDATE public.compra_nota_auto
     SET estado = p_estado, detalle = p_detalle, procesada_por = p_quien, avisado_at = now(), updated_at = now()
   WHERE document_id = p_doc;
  v_e := public.compra_nota_auto_estado(p_doc);
  IF v_e IS NULL THEN RETURN NULL; END IF;
  v_salieron := (v_e->>'resueltos')::int;
  v_faltan := (v_e->>'total')::int - v_salieron;
  v_num := ltrim(right(coalesce(v_e->>'numero_control', ''), 15), '0');
  SELECT string_agg(split_part(r->>'descripcion', '\r', 1), ', ' ORDER BY (r->>'item')::int)
    INTO v_lista
    FROM jsonb_array_elements(v_e->'renglones') r WHERE NOT (r->>'resuelto')::boolean;

  v_titulo := 'Nota de crédito ' || v_num || ' de ' || coalesce(v_e->>'proveedor', 'proveedor');
  v_cuerpo := CASE WHEN v_salieron = 1 THEN 'Se dio salida a 1 producto.' ELSE 'Se dio salida a ' || v_salieron || ' productos.' END
           || CASE WHEN v_faltan = 0 THEN ' Está completa.'
                   ELSE ' ' || v_faltan || CASE WHEN v_faltan = 1 THEN ' queda' ELSE ' quedan' END || ' para revisar: ' || coalesce(v_lista, '') || '.' END
           || CASE WHEN p_estado <> 'procesada' THEN ' ' || coalesce(p_detalle, '') ELSE '' END;

  SELECT array_agg(DISTINCT e.id) INTO v_gente
    FROM public.employees e
    JOIN public.role_permissions rp ON rp.role_id = e.role_id
   WHERE e.status = 'ACTIVO' AND (e.tipo_ficha IS NULL OR e.tipo_ficha = 'empleado')
     AND rp.module_key IN ('compras', 'cargar_compra') AND rp.can_edit;
  IF v_gente IS NOT NULL THEN
    PERFORM public.notify_employees(v_gente, 'COMPRA_NOTA_CREDITO', v_titulo, v_cuerpo, '/cargar-compra?tab=erroneos',
      jsonb_build_object('document_id', p_doc, 'resueltos', v_salieron, 'faltan', v_faltan), true, NULL);
  END IF;

  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source)
  VALUES (p_quien, CASE WHEN p_quien IS NULL THEN 'Proceso automático' END, 'COMPRA_NOTA_AUTOMATICA', p_doc::text,
          jsonb_build_object('nota', v_e->>'numero_control', 'proveedor', v_e->>'proveedor', 'estado', p_estado,
                             'resueltos', v_salieron, 'faltan', v_faltan, 'detalle', p_detalle,
                             'renglones', v_e->'renglones'), 'sistema');
  RETURN v_e;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.compra_nota_auto_cerrar(bigint, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compra_nota_auto_cerrar(bigint, text, text, uuid) TO service_role;
