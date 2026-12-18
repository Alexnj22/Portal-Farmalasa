SET lock_timeout = '5s';

-- El margen de un cliente mayorista sólo para quien ve costos (usuario,
-- 2026-12-18: «solo que lo vea quien ve costos»). El personal de sucursal
-- tiene Mayoristas pero no el permiso de costos: ve «—».
--
-- `mayoristas_listado` es DEFINER: el margen se calcula sólo si
-- `auth_ve_costos()`. Y la columna `costo` de `mayoristas_resumen_mensual`
-- sale de la API con el mismo mecanismo que lotes/kardex/presentaciones
-- (nadie la lee desde el navegador; las funciones que la usan son DEFINER).
CREATE OR REPLACE FUNCTION public.mayoristas_listado()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_v2 boolean := public.mayorista_v2();
        v_ve_costos boolean := (SELECT public.auth_ve_costos());
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('mayoristas', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH r AS (
      SELECT customer_id, sum(total) total, sum(a_mayoreo) a_mayoreo, sum(a_plus) a_plus, sum(facturas) facturas,
             sum(facturas_mayoreo) facturas_mayoreo, max(mayor_factura) mayor_factura, max(ultima_compra) ultima_compra,
             sum(total) FILTER (WHERE mes >= date_trunc('month', current_date - interval '3 months')::date
                                  AND mes < date_trunc('month', current_date)::date) / 3.0 AS prom_3m,
             sum(elegible) FILTER (WHERE mes >= date_trunc('month', current_date - interval '3 months')::date
                                  AND mes < date_trunc('month', current_date)::date) / 3.0 AS prom_3m_elegible,
             sum(total) FILTER (WHERE mes < date_trunc('month', current_date)::date) / 6.0 AS prom_6m,
             sum(costo) AS costo,
             count(*) FILTER (WHERE facturas > 0 AND mes < date_trunc('month', current_date)::date) AS meses_con_compra
        FROM public.mayoristas_resumen_mensual
       WHERE mes >= date_trunc('month', current_date - interval '6 months')::date
       GROUP BY 1
    )
    SELECT coalesce(json_agg(json_build_object(
      'customer_id', c.id, 'nombre', c.name, 'documento', coalesce(c.dui, c.nit), 'telefono', c.phone, 'categoria', c.categoria,
      'total', round(coalesce(r.total, 0), 2), 'a_mayoreo', round(coalesce(r.a_mayoreo, 0) + coalesce(r.a_plus, 0), 2),
      'a_plus', round(coalesce(r.a_plus, 0), 2), 'facturas', coalesce(r.facturas, 0), 'facturas_mayoreo', coalesce(r.facturas_mayoreo, 0),
      'mayor_factura', coalesce(r.mayor_factura, 0), 'ultima_compra', r.ultima_compra,
      'margen', CASE WHEN v_ve_costos AND coalesce(r.total, 0) > 0 THEN round((1 - r.costo / r.total) * 100, 1) END,
      'meses_con_compra', coalesce(r.meses_con_compra, 0),
      'primera_compra', (SELECT min(si.fecha) FROM public.sales_invoices si WHERE si.customer_id = c.id),
      'ficha_completa', btrim(coalesce(c.name, '')) <> '' AND coalesce(nullif(btrim(c.dui), ''), nullif(btrim(c.nit), '')) IS NOT NULL
                        AND length(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g')) >= 8
                        AND (NOT v_v2 OR c.tipo_persona IS DISTINCT FROM 'juridica'
                             OR coalesce(c.email, '') ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
      'tipo_persona', c.tipo_persona, 'correo', nullif(btrim(coalesce(c.email, '')), ''),
      'falta_correo', v_v2 AND c.tipo_persona = 'juridica' AND coalesce(c.email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$',
      'prom_3m', round(coalesce(r.prom_3m, 0), 2), 'prom_6m', round(coalesce(r.prom_6m, 0), 2),
      'prom_3m_elegible', round(coalesce(r.prom_3m_elegible, 0), 2),
      'cumple', coalesce(r.prom_3m, 0) >= 100 OR coalesce(r.mayor_factura, 0) >= 500,
      'rango_sugerido', public.mayorista_rango_de(CASE WHEN v_v2 THEN r.prom_3m_elegible ELSE r.prom_3m END),
      'vence_respuesta', CASE WHEN v_v2 AND m.estado = 'solicitado' AND m.solicitado_at IS NOT NULL
                              THEN public.sumar_dias_habiles((m.solicitado_at AT TIME ZONE 'America/El_Salvador')::date, 5) END,
      'retiro_por_inactividad', coalesce(m.retiro_por_inactividad, false),
      'precio_en_nombre', CASE WHEN c.name ~ '\(5\)' THEN 'mayoreo_plus' WHEN c.name ~ '\(4\)' THEN 'mayoreo' END,
      'precio_sugerido', CASE WHEN c.name ~ '\(5\)' THEN 'mayoreo_plus' WHEN c.name ~ '\(4\)' THEN 'mayoreo'
                              WHEN coalesce(r.a_plus, 0) > coalesce(r.a_mayoreo, 0) THEN 'mayoreo_plus' ELSE 'mayoreo' END,
      'estado', m.estado, 'precio', m.precio, 'origen', m.origen, 'solicitado_at', m.solicitado_at, 'resuelto_at', m.resuelto_at,
      'nota_solicitud', m.nota_solicitud, 'solicitado_por', se.name, 'solicitado_por_id', m.solicitado_por,
      'resuelto_por', re.name, 'resuelto_por_id', m.resuelto_por,
      'retiro_programado', m.retiro_programado, 'motivo', m.motivo,
      'precio_programado', m.precio_programado, 'precio_programado_el', m.precio_programado_el,
      'rango', CASE WHEN m.estado = 'aprobado' THEN public.mayorista_rango(c.id) END)
      ORDER BY (m.estado = 'solicitado') DESC NULLS LAST, coalesce(r.a_mayoreo, 0) + coalesce(r.a_plus, 0) DESC), '[]'::json)
      FROM public.customers c
      LEFT JOIN r ON r.customer_id = c.id
      LEFT JOIN public.clientes_mayoristas m ON m.customer_id = c.id
      LEFT JOIN public.employees se ON se.id = m.solicitado_por
      LEFT JOIN public.employees re ON re.id = m.resuelto_por
     WHERE r.customer_id IS NOT NULL OR m.customer_id IS NOT NULL OR c.name ~ '\([45]\)');
END $function$;

CREATE OR REPLACE FUNCTION public.costo_fuera_de_la_api()
RETURNS TABLE (tabla regclass, columnas text[])
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $fn$
  VALUES ('public.lotes'::regclass,                      ARRAY['costo_unidad', 'costo_confirmado']),
         ('public.lote_kardex'::regclass,                ARRAY['costo_unidad']),
         ('public.producto_presentaciones'::regclass,    ARRAY['costo']),
         ('public.mayoristas_resumen_mensual'::regclass, ARRAY['costo']);
$fn$;

SELECT public.regrant_sin_costo('public.mayoristas_resumen_mensual'::regclass, ARRAY['costo']);
