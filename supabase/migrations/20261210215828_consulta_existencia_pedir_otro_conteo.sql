SET lock_timeout = '5s';

-- Consultas de existencia: «Pedir otro conteo», por sucursal o general
-- (pedido del usuario, 2026-12-10): «por si se ingresó por error».
--
-- Vale para una sucursal que YA contó, cuadre o no (CUADRA, DESCUADRE,
-- AJUSTADA, SIN_AJUSTE). Lo que hace, igual que el `recontar` de la pantalla:
--   · un descuadre sin resolver se cierra SIN_AJUSTE con el motivo en la nota
--     (la consulta vieja no queda colgando);
--   · se abre una consulta nueva del mismo producto a esas sucursales — por
--     sucursal vale la última, así que el conteo nuevo reemplaza al anterior;
--   · a la sucursal le llega el aviso con el motivo;
--   · queda en audit_logs (CONSULTA_EXISTENCIA_OTRO_CONTEO).
-- Permiso: el de Ajustar (`requests_inventario.can_approve`), en una sola
-- transacción para que «general» no quede a medias.
-- Una sucursal que ya tiene ese producto por contar se salta (no se duplica).

CREATE OR REPLACE FUNCTION public.consulta_existencia_pedir_otro_conteo(p_salas uuid[], p_motivo text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_yo     uuid := public.auth_employee_id();
  v_prod   record;
  v_id     uuid;
  v_total  integer := 0;
  r        record;
BEGIN
  IF NOT public.auth_has_module_permission('requests_inventario', 'can_approve') THEN
    RAISE EXCEPTION 'SIN_PERMISO';
  END IF;
  IF v_motivo IS NULL THEN RAISE EXCEPTION 'MOTIVO_REQUERIDO'; END IF;
  IF p_salas IS NULL OR cardinality(p_salas) = 0 THEN RAISE EXCEPTION 'SIN_SALAS'; END IF;

  FOR v_prod IN
    SELECT c.erp_product_id, min(c.origen) AS origen, p.nombre,
           array_agg(DISTINCT s.erp_sucursal_id::integer) AS sucursales,
           array_agg(s.id) AS filas
      FROM public.consultas_existencia_salas s
      JOIN public.consultas_existencia c ON c.id = s.consulta_id
      JOIN public.products p ON p.id = c.erp_product_id
     WHERE s.id = ANY (p_salas)
       AND s.estado IN ('CUADRA', 'DESCUADRE', 'AJUSTADA', 'SIN_AJUSTE')
       AND NOT EXISTS (
         SELECT 1 FROM public.consultas_existencia_salas s2
           JOIN public.consultas_existencia c2 ON c2.id = s2.consulta_id
          WHERE c2.erp_product_id = c.erp_product_id AND s2.erp_sucursal_id = s.erp_sucursal_id
            AND s2.estado IN ('PENDIENTE', 'RECONTAR'))
     GROUP BY c.erp_product_id, p.nombre
  LOOP
    UPDATE public.consultas_existencia_salas
       SET estado = 'SIN_AJUSTE', resuelto_por = v_yo, resuelto_at = now(),
           nota = 'Se pidió otro conteo: ' || v_motivo
     WHERE id = ANY (v_prod.filas) AND estado = 'DESCUADRE';

    INSERT INTO public.consultas_existencia (pedido_por, pedido_desde, erp_product_id, motivo, origen)
    VALUES (v_yo, public.auth_employee_branch_id(), v_prod.erp_product_id,
            'Otro conteo: ' || v_motivo, coalesce(v_prod.origen, 'manual'))
    RETURNING id INTO v_id;

    INSERT INTO public.consultas_existencia_salas (consulta_id, erp_sucursal_id, branch_id)
    SELECT v_id, m.erp_sucursal_id, m.branch_id
      FROM public.erp_sucursal_map m
     WHERE m.erp_sucursal_id = ANY (v_prod.sucursales);

    FOR r IN SELECT s.branch_id, b.name FROM public.consultas_existencia_salas s
               LEFT JOIN public.branches b ON b.id = s.branch_id
              WHERE s.consulta_id = v_id LOOP
      PERFORM public.notify_employees(
        public.consulta_existencia_contadores(r.branch_id), 'SYSTEM',
        'Contar otra vez · ' || v_prod.nombre,
        'Piden otro conteo: ' || v_motivo || '. Cuenta lo que hay en el estante, por presentación, y escríbelo en el portal.',
        '/conteo-inventario?tab=consultas',
        jsonb_build_object('consulta_existencia', v_id, 'erp_product_id', v_prod.erp_product_id, 'otro_conteo', true),
        true, r.branch_id::int);

      INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, branch_id, branch_name)
      SELECT v_yo, e.name, 'CONSULTA_EXISTENCIA_OTRO_CONTEO', v_id::text,
             jsonb_build_object('erp_product_id', v_prod.erp_product_id, 'producto', v_prod.nombre,
                                'motivo', v_motivo, 'filas_anteriores', to_jsonb(v_prod.filas)),
             'ADMIN_PANEL', r.branch_id, r.name
        FROM (SELECT (SELECT name FROM public.employees WHERE id = v_yo) AS name) e;

      v_total := v_total + 1;
    END LOOP;
  END LOOP;

  IF v_total = 0 THEN RAISE EXCEPTION 'YA_PEDIDA'; END IF;
  RETURN v_total;
END
$function$;

REVOKE EXECUTE ON FUNCTION public.consulta_existencia_pedir_otro_conteo(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consulta_existencia_pedir_otro_conteo(uuid[], text) TO authenticated, service_role;
