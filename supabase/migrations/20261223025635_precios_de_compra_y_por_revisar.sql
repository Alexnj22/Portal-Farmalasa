-- Una compra que cambia el Regular recalcula los otros precios (usuario,
-- 2026-12-22: «corrige que no vuelva a pasar»). Aquí va lo que necesita la base:
--   1. el origen «compra» en la cola de precios;
--   2. lo retenido desde el 8 de diciembre termina solo, sin duplicar un precio;
--   3. la lista de precios por revisar y su aviso de la mañana, que cubre lo que
--      no pasó por el portal. No escribe ningún precio.
SET lock_timeout = '5s';

ALTER TABLE public.precio_cambios DROP CONSTRAINT IF EXISTS precio_cambios_origen_check;
ALTER TABLE public.precio_cambios ADD CONSTRAINT precio_cambios_origen_check
  CHECK (origen = ANY (ARRAY['manual', 'regla_producto', 'regla_laboratorio', 'masivo', 'lote', 'promocion', 'compra']));

-- Los 17 lotes retenidos al 22-dic siguen subiendo solos cuando se acaba lo
-- barato: la carga ya no retiene ninguno más. Si mientras tanto otra
-- presentación del mismo tamaño ya tiene ese Regular, el lote se vende por ahí y
-- la subida se cancela: subirla dejaría dos iguales. (Cuerpo de la función viva,
-- más esa condición.)
CREATE OR REPLACE FUNCTION public.precios_por_lote_pendientes()
 RETURNS json
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH pend AS (
    SELECT l.id, l.product_id, l.vineta, l.vineta_unidades, l.precio_retenido, pp.tipo_erp, c.cargado_por,
           l.vineta / l.vineta_unidades AS pu
    FROM lotes l
    JOIN producto_presentaciones pp ON pp.id_prp = l.vineta_id_prp
    LEFT JOIN compra_registro c ON c.id = l.compra_registro_id
    WHERE l.precio_retenido IS NOT NULL AND l.vineta > 0 AND l.vineta_unidades > 0
      AND public.promocion_precio_fijo_vigente(l.product_id::integer) IS NULL
  ),
  ex AS (
    SELECT l.id, l.product_id,
           CASE WHEN l.vineta > 0 AND l.vineta_unidades > 0 THEN l.vineta / l.vineta_unidades END AS pu,
           CASE WHEN l.en_generico OR (l.lote = 'INICIAL' AND l.existencia_calculada IS NOT NULL) THEN l.existencia_calculada
                ELSE (SELECT coalesce(sum(e.existencia), 0) FROM lote_existencias e WHERE e.lote_id = l.id AND NOT e.vencidos) END AS existencia
    FROM lotes l WHERE l.product_id IN (SELECT product_id FROM pend)
  ),
  juicio AS (
    SELECT p.*, pr.vineta AS precio_hoy,
           CASE
             WHEN pr.vineta IS NULL OR abs(pr.vineta - p.precio_retenido) > 0.005 OR p.cargado_por IS NULL THEN 'cancelar'
             WHEN EXISTS (SELECT 1 FROM product_precios g
                           WHERE g.product_id = p.product_id AND g.activo AND g.id_presentacion <> p.tipo_erp
                             AND g.factor = p.vineta_unidades AND abs(g.vineta - p.vineta) <= 0.005) THEN 'cancelar'
             WHEN NOT EXISTS (SELECT 1 FROM ex WHERE ex.product_id = p.product_id AND ex.id <> p.id AND ex.existencia > 0
                                AND (ex.pu IS NULL OR ex.pu < p.pu - 0.00005)) THEN 'subir'
           END AS accion
    FROM pend p
    LEFT JOIN product_precios pr ON pr.product_id = p.product_id AND pr.id_presentacion = p.tipo_erp AND pr.activo
  )
  -- Si dos lotes retenidos suben a la vez, sube al más barato de ellos.
  SELECT coalesce(json_agg(to_json(t)), '[]'::json) FROM (
    SELECT DISTINCT ON (product_id, tipo_erp, accion) product_id, tipo_erp AS id_presentacion, accion,
           round(vineta, 2) AS regular, precio_retenido, precio_hoy, cargado_por AS empleado_id,
           (SELECT array_agg(j.id) FROM juicio j WHERE j.product_id = juicio.product_id AND j.tipo_erp = juicio.tipo_erp AND j.accion = juicio.accion
              AND (juicio.accion = 'cancelar' OR j.vineta <= juicio.vineta + 0.005)) AS lote_ids
    FROM juicio WHERE accion IS NOT NULL
    ORDER BY product_id, tipo_erp, accion, vineta
  ) t
$function$;

CREATE TABLE public.precio_por_revisar (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id      integer NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  id_presentacion integer NOT NULL,
  motivo          text NOT NULL CHECK (motivo IN ('en_cero', 'bajo_costo', 'publico_sobre_regular', 'distinto_a_su_igual', 'no_sigue_porcentaje', 'regular_solo')),
  avisado_at      timestamptz,
  resuelto_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.precio_por_revisar IS
  'Precios que alguien tiene que mirar. Los llena y los cierra `precios_por_revisar_al_dia`; no se escriben a mano.';
CREATE UNIQUE INDEX precio_por_revisar_abierto_uq ON public.precio_por_revisar (product_id, id_presentacion, motivo) WHERE resuelto_at IS NULL;
CREATE INDEX precio_por_revisar_product_idx ON public.precio_por_revisar (product_id);
ALTER TABLE public.precio_por_revisar ENABLE ROW LEVEL SECURITY;
CREATE POLICY precio_por_revisar_select ON public.precio_por_revisar FOR SELECT TO authenticated
  USING ((SELECT public.auth_has_module_permission('productos_editar_precios', 'can_view')));
CREATE POLICY bloqueo_global ON public.precio_por_revisar AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.auth_no_bloqueado())) WITH CHECK ((SELECT public.auth_no_bloqueado()));
REVOKE ALL ON public.precio_por_revisar FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.precio_por_revisar FROM authenticated;

-- Lo que hoy está mal, calculado desde el catálogo.
CREATE FUNCTION public.precios_que_revisar()
 RETURNS TABLE (product_id integer, id_presentacion integer, motivo text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH b AS MATERIALIZED (
    SELECT pp.product_id, pp.id_presentacion, pp.factor, pp.costo, pp.vineta,
           pp.descuento_1, pp.vip, pp.clinica, pp.mayoreo,
           r.descuento_1 AS r1, r.vip AS r2, r.clinica AS r3, r.mayoreo AS r4
      FROM public.product_precios pp
      JOIN public.products p ON p.id = pp.product_id AND p.activo
      LEFT JOIN public.precio_reglas r ON r.product_id = pp.product_id
     WHERE pp.activo
       -- Con el precio fijo de una promoción los montos son a propósito.
       AND NOT EXISTS (SELECT 1 FROM public.promocion_renglon pr
                        WHERE pr.erp_product_id = pp.product_id AND pr.estado = 'abierto'
                          AND public.promocion_precio_fijo_vigente(pp.product_id) IS NOT NULL)
  ), subio AS (
    -- El último cambio del Regular de cada presentación.
    SELECT c.product_id, c.id_presentacion, max(c.detected_at) AS cuando
      FROM public.product_precios_changelog c
     WHERE c.campo = 'vineta' AND c.detected_at > now() - interval '60 days'
     GROUP BY 1, 2
  ), iguales AS (
    -- Mismo tamaño y mismo Regular con los otros precios distintos. Agrupado:
    -- comparar cada fila contra todas costaba 5.4 s.
    SELECT i.product_id, i.factor, i.vineta FROM b i
     GROUP BY 1, 2, 3 HAVING count(DISTINCT (i.descuento_1, i.vip, i.clinica, i.mayoreo)) > 1
  )
  SELECT b.product_id, b.id_presentacion, m.motivo
    FROM b
    LEFT JOIN iguales g ON g.product_id = b.product_id AND g.factor = b.factor AND g.vineta = b.vineta
    LEFT JOIN subio s ON s.product_id = b.product_id AND s.id_presentacion = b.id_presentacion
    CROSS JOIN LATERAL (VALUES
      ('en_cero', b.vineta = 0 OR b.descuento_1 = 0 OR b.vip = 0 OR b.clinica = 0 OR b.mayoreo = 0),
      ('bajo_costo', b.costo > 0 AND EXISTS (
         SELECT 1 FROM (VALUES (b.vineta), (b.descuento_1), (b.vip), (b.clinica), (b.mayoreo)) v(x)
          WHERE v.x > 0 AND v.x < b.costo - 0.005)),
      ('publico_sobre_regular', b.vineta > 0 AND b.descuento_1 > b.vineta + 0.005),
      ('distinto_a_su_igual', g.product_id IS NOT NULL),
      ('no_sigue_porcentaje', b.vineta > 0 AND EXISTS (
         SELECT 1 FROM (VALUES (b.descuento_1, b.r1), (b.vip, b.r2), (b.clinica, b.r3), (b.mayoreo, b.r4)) v(x, pct)
          WHERE v.pct IS NOT NULL AND abs(v.x - least(b.vineta, public.precio_con_descuento(b.vineta, v.pct))) > 0.005)),
      -- Sin porcentaje no hay contra qué comparar: se mira si el Regular se movió solo.
      ('regular_solo', coalesce(b.r1, b.r2, b.r3, b.r4) IS NULL AND s.cuando IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.product_precios_changelog o
                          WHERE o.product_id = b.product_id AND o.id_presentacion = b.id_presentacion
                            AND o.campo IN ('descuento_1', 'vip', 'clinica', 'mayoreo') AND o.detected_at >= s.cuando))
    ) m(motivo, si)
   WHERE m.si
$function$;
REVOKE EXECUTE ON FUNCTION public.precios_que_revisar() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.precios_que_revisar() TO service_role;

-- Pone la lista al día y, de mañana, avisa sólo lo nuevo. No escribe precios.
CREATE FUNCTION public.precios_por_revisar_al_dia(p_avisar boolean DEFAULT true)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_nuevos   integer;
  v_cerrados integer;
  v_prod     integer := 0;
  v_cuerpo   text;
  v_gente    uuid[];
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _precios_hoy (product_id integer, id_presentacion integer, motivo text) ON COMMIT DROP;
  TRUNCATE _precios_hoy;
  INSERT INTO _precios_hoy SELECT q.product_id, q.id_presentacion, q.motivo FROM public.precios_que_revisar() q;

  UPDATE public.precio_por_revisar r SET resuelto_at = now()
   WHERE r.resuelto_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM _precios_hoy h
                      WHERE h.product_id = r.product_id AND h.id_presentacion = r.id_presentacion AND h.motivo = r.motivo);
  GET DIAGNOSTICS v_cerrados = ROW_COUNT;

  INSERT INTO public.precio_por_revisar (product_id, id_presentacion, motivo, avisado_at)
  SELECT h.product_id, h.id_presentacion, h.motivo, CASE WHEN p_avisar THEN NULL ELSE now() END FROM _precios_hoy h
  ON CONFLICT (product_id, id_presentacion, motivo) WHERE resuelto_at IS NULL DO NOTHING;
  GET DIAGNOSTICS v_nuevos = ROW_COUNT;

  IF p_avisar AND EXISTS (SELECT 1 FROM public.precio_por_revisar WHERE resuelto_at IS NULL AND avisado_at IS NULL) THEN
    SELECT array_agg(DISTINCT e.id) INTO v_gente
      FROM public.employees e
      JOIN public.role_permissions rp ON rp.role_id IN (e.role_id, e.secondary_role_id)
     WHERE rp.module_key = 'productos_editar_precios' AND rp.can_edit
       AND e.status = 'ACTIVO' AND coalesce(e.tipo_ficha, 'empleado') = 'empleado';
    -- Lo que hace perder dinero va primero.
    WITH n AS (
      SELECT r.product_id, p.nombre,
             min(CASE r.motivo WHEN 'bajo_costo' THEN 1 WHEN 'en_cero' THEN 2 WHEN 'publico_sobre_regular' THEN 3
                               WHEN 'no_sigue_porcentaje' THEN 4 WHEN 'regular_solo' THEN 5 ELSE 6 END) AS orden
        FROM public.precio_por_revisar r JOIN public.products p ON p.id = r.product_id
       WHERE r.resuelto_at IS NULL AND r.avisado_at IS NULL GROUP BY 1, 2
    ), k AS (SELECT n.*, row_number() OVER (ORDER BY n.orden, n.nombre) AS i, count(*) OVER () AS total FROM n)
    SELECT max(k.total), string_agg(btrim(k.nombre) || ': ' ||
             (ARRAY['un precio bajo el costo', 'un precio en $0', 'el Público pasa del Regular',
                    'no sigue su porcentaje', 'sólo cambió el Regular', 'distinto a su presentación igual'])[k.orden], '. ' ORDER BY k.i)
           FILTER (WHERE k.i <= 5)
      INTO v_prod, v_cuerpo FROM k;
    IF coalesce(cardinality(v_gente), 0) > 0 THEN
      PERFORM public.notify_employees(v_gente, 'PRECIOS_POR_REVISAR',
        CASE WHEN v_prod = 1 THEN 'Un producto con precios por revisar' ELSE v_prod || ' productos con precios por revisar' END,
        v_cuerpo || CASE WHEN v_prod > 5 THEN '. Y ' || (v_prod - 5) || ' más.' ELSE '.' END,
        '/productos?tab=precios', jsonb_build_object('productos', v_prod), true);
      UPDATE public.precio_por_revisar SET avisado_at = now() WHERE resuelto_at IS NULL AND avisado_at IS NULL;
    END IF;
  END IF;
  RETURN json_build_object('nuevos', v_nuevos, 'cerrados', v_cerrados, 'avisados', v_prod);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.precios_por_revisar_al_dia(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.precios_por_revisar_al_dia(boolean) TO service_role;

-- La lista que ve quien edita precios.
CREATE FUNCTION public.get_precios_por_revisar()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('productos_editar_precios', 'can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(json_agg(to_json(t)), '[]'::json) FROM (
      SELECT r.product_id, btrim(p.nombre) AS nombre, r.id_presentacion, pp.descripcion, pp.factor,
             pp.vineta, pp.descuento_1, pp.vip, pp.clinica, pp.mayoreo,
             array_agg(r.motivo ORDER BY r.motivo) AS motivos, min(r.created_at) AS desde
        FROM public.precio_por_revisar r
        JOIN public.products p ON p.id = r.product_id
        JOIN public.product_precios pp ON pp.product_id = r.product_id AND pp.id_presentacion = r.id_presentacion
       WHERE r.resuelto_at IS NULL
       GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10
       ORDER BY bool_or(r.motivo = 'bajo_costo') DESC, bool_or(r.motivo = 'en_cero') DESC, btrim(p.nombre), r.id_presentacion) t);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.get_precios_por_revisar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_precios_por_revisar() TO authenticated, service_role;

INSERT INTO public.avisos_clase (tipo, subtipo, clase, motivo)
VALUES ('PRECIOS_POR_REVISAR', '', 'por_decidir', 'precios que alguien tiene que corregir');

-- Lo que ya existe entra sin sonar.
SELECT public.precios_por_revisar_al_dia(false);

SELECT cron.schedule('precios-por-revisar-0820-sv', '20 14 * * *', 'SELECT public.precios_por_revisar_al_dia()');
