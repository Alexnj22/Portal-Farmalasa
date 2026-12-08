SET lock_timeout = '5s';
-- El precio sigue al lote (2026-12-08, camino «a» del usuario).
-- Mientras se venda en el ERP hay UN precio por presentación. Una viñeta más
-- cara no lo sube mientras quede en la cadena existencia más barata:
-- `cargar-compra-erp` manda la línea con el precio de hoy y anota en el
-- registro la viñeta impresa (`vineta`) y el precio que se quedó
-- (`precio_retenido`). El lote hereda `precio_retenido`; cuando se acaba lo
-- barato, `precios-catalogo` («subir_por_lote») sube el Regular a la viñeta
-- del lote con las listas de su regla, por la misma cola de `precio_cambios`.
-- Si alguien cambia el precio a mano antes, la subida se cancela: gana la mano.

ALTER TABLE public.compra_registro ADD COLUMN IF NOT EXISTS precio_retenido numeric(12,4);
ALTER TABLE public.lotes ADD COLUMN IF NOT EXISTS precio_retenido numeric(12,4);
CREATE INDEX IF NOT EXISTS lotes_precio_retenido_idx ON public.lotes (product_id) WHERE precio_retenido IS NOT NULL;

ALTER TABLE public.precio_cambios DROP CONSTRAINT IF EXISTS precio_cambios_origen_check;
ALTER TABLE public.precio_cambios ADD CONSTRAINT precio_cambios_origen_check
  CHECK (origen IN ('manual','regla_producto','regla_laboratorio','masivo','lote'));

-- El registro: la viñeta es la IMPRESA (si se retuvo, no la de la línea).
CREATE OR REPLACE FUNCTION public.compra_registro_anotar_carga(p_carga_id bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c public.compra_carga%ROWTYPE;
  v_fecha date; v_tipo text; v_num text; v_ctrl text; v_nit text; v_nom text;
  v_emp uuid; n integer;
BEGIN
  SELECT * INTO c FROM public.compra_carga WHERE id = p_carga_id;
  IF NOT FOUND OR c.estado <> 'verificada' THEN RETURN 0; END IF;

  IF c.manual_id IS NOT NULL THEN
    SELECT m.fecha_emision, m.tipo_doc, coalesce(nullif(m.serie, '') || '-', '') || m.numero, NULL, m.proveedor_nit, m.proveedor_nombre
      INTO v_fecha, v_tipo, v_num, v_ctrl, v_nit, v_nom
      FROM public.compra_documento_manual m WHERE m.id = c.manual_id;
  ELSE
    SELECT d.fecha_emision, CASE d.tipo_dte WHEN '03' THEN 'CCF' WHEN '01' THEN 'FAC' ELSE d.tipo_dte END,
           d.codigo_generacion::text, d.numero_control, d.emisor_nit, d.emisor_nombre
      INTO v_fecha, v_tipo, v_num, v_ctrl, v_nit, v_nom
      FROM public.purchase_dte_documents d WHERE d.id = c.document_id;
  END IF;

  SELECT e.id INTO v_emp FROM public.employees e
   WHERE e.id = c.creado_por
      OR e.id = (SELECT l.employee_id FROM public.employee_auth_accounts l WHERE l.auth_user_id = c.creado_por)
   ORDER BY (e.id = c.creado_por) DESC LIMIT 1;

  INSERT INTO public.compra_registro (
    carga_id, renglon, erp_compra_id, document_id, manual_id,
    fecha_documento, tipo_documento, numero_documento, numero_control, proveedor_nit, proveedor_nombre,
    uso, tipo, erp_product_id, producto, codigo_proveedor, descripcion_proveedor,
    id_presentacion, presentacion, unidades_por_presentacion, cantidad, unidades,
    precio_lista, descuento_renglon, descuento_pie_pct,
    costo, costo_unidad, costo_anterior, vineta, vineta_anterior,
    lote, vence, vence_pendiente, reparto, cargado_por, cargado_at, llegaron,
    descuento_nota, regalo_nota, lotes, precio_retenido)
  SELECT c.id, (r->>'renglon')::int, c.erp_compra_id, c.document_id, c.manual_id,
         v_fecha, v_tipo, v_num, v_ctrl, v_nit, v_nom,
         c.uso,
         CASE WHEN l->>'bandera' = 'SERVICIO' THEN 'consumo'
              WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(c.revision->'erroneos', '[]')) e
                            WHERE (e->>'renglon')::int = (r->>'renglon')::int) THEN 'erroneo'
              WHEN coalesce((r->>'regalo')::boolean, false) THEN 'regalo'
              ELSE 'producto' END,
         CASE WHEN l->>'id_producto' ~ '^\d+$' THEN (l->>'id_producto')::int END,
         (SELECT p.nombre FROM public.products p
           WHERE l->>'id_producto' ~ '^\d+$' AND p.id = (l->>'id_producto')::int),
         r->>'codigo_proveedor', r->>'descripcion',
         l->>'id_presentacion', r->>'presentacion_nombre',
         nullif(l->>'unidad', '')::numeric, nullif(l->>'cant', '')::numeric,
         nullif(l->>'cant', '')::numeric * coalesce(nullif(l->>'unidad', '')::numeric, 1),
         (r->>'precio_lista')::numeric, (r->>'descuento_renglon')::numeric, (r->>'descuento_pie_pct')::numeric,
         nullif(l->>'compra', '')::numeric,
         round(nullif(l->>'compra', '')::numeric / coalesce(nullif(nullif(l->>'unidad', '')::numeric, 0), 1), 6),
         (r->>'costo_anterior')::numeric,
         CASE WHEN l->>'bandera' = 'PRODUCTO' THEN coalesce(nullif(r->>'vineta_impresa', '')::numeric, nullif(l->>'venta', '')::numeric) END,
         (r->>'venta_anterior')::numeric,
         coalesce(nullif(l->>'numero_lote', ''), nullif(r->>'lote_leido', '')),
         CASE WHEN l->>'vence' ~ '^\d{4}-\d{2}-\d{2}$' THEN (l->>'vence')::date END,
         coalesce((r->>'vence_pendiente')::boolean, false),
         (SELECT jsonb_object_agg(x->>'branch_id', (x->>'paquetes')::numeric * (x->>'unidad')::numeric)
            FROM jsonb_array_elements(coalesce(c.revision->'reparto', '[]')) x
           WHERE (x->>'renglon')::int = (r->>'renglon')::int),
         v_emp, c.updated_at, nullif(r->>'llegaron', '')::numeric,
         nullif(r->>'rebaja_nota', '')::numeric, nullif(r->>'regalo_nota', '')::numeric,
         CASE WHEN (CASE WHEN jsonb_typeof(r->'lotes') = 'array' THEN jsonb_array_length(r->'lotes') ELSE 0 END) > 1 THEN r->'lotes' END,
         CASE WHEN l->>'bandera' = 'PRODUCTO' THEN nullif(r->>'precio_retenido', '')::numeric END
    FROM jsonb_array_elements(coalesce(c.revision->'renglones', '[]')) r
    CROSS JOIN LATERAL (SELECT r->'linea' AS l) z
   WHERE jsonb_typeof(r->'linea') = 'object'
  ON CONFLICT (carga_id, renglon) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO public.compra_por_llegar (registro_id, carga_id, faltan)
  SELECT g.id, g.carga_id, g.unidades - g.llegaron
    FROM public.compra_registro g
   WHERE g.carga_id = c.id AND g.llegaron IS NOT NULL AND g.unidades > g.llegaron
  ON CONFLICT (registro_id) DO NOTHING;
  RETURN n;
END $function$;

-- Los lotes heredan el precio retenido de su compra más reciente.
CREATE OR REPLACE FUNCTION public.lotes_de_compras(p_ids bigint[] DEFAULT NULL::bigint[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_n int; v_m int;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _lc (
    registro_id bigint, product_id int, lote text, origen text, vence date, vineta numeric,
    id_prp bigint, unidades_pres numeric, costo numeric, prov_nom text, prov_nit text, fecha date,
    precio_retenido numeric
  ) ON COMMIT DROP;
  TRUNCATE _lc;
  INSERT INTO _lc
  SELECT c.id, c.erp_product_id,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'E' || c.id || CASE WHEN l.n > 1 THEN '-' || l.k ELSE '' END
              ELSE lote_normal(l.lote) END,
         CASE WHEN lote_normal(l.lote) = 'INICIAL' THEN 'interno' ELSE 'laboratorio' END,
         l.vence, coalesce(l.vineta, c.vineta),
         CASE WHEN c.id_presentacion ~ '^\d+$' THEN c.id_presentacion::bigint END, c.unidades_por_presentacion,
         c.costo_unidad, c.proveedor_nombre, c.proveedor_nit, c.fecha_documento,
         -- Sólo retiene el lote que de verdad vale más que el precio que se quedó.
         CASE WHEN c.precio_retenido > 0 AND coalesce(l.vineta, c.vineta) > c.precio_retenido + 0.005 THEN c.precio_retenido END
  FROM compra_registro c
  CROSS JOIN LATERAL (
    SELECT x->>'lote' lote, nullif(x->>'vence', '')::date vence, nullif(x->>'vineta', '')::numeric vineta,
           k, count(*) OVER () n
    FROM jsonb_array_elements(coalesce(c.lotes, '[]')) WITH ORDINALITY AS t(x, k)
    UNION ALL
    SELECT c.lote, c.vence, NULL, 1, 1 WHERE jsonb_array_length(coalesce(c.lotes, '[]')) = 0
  ) l
  WHERE c.tipo IN ('producto', 'regalo') AND c.uso = 'venta' AND c.erp_product_id IS NOT NULL
    AND (p_ids IS NULL OR c.id = ANY (p_ids));

  -- Lotes nuevos con todos sus datos.
  INSERT INTO lotes (product_id, lote, origen, vence, vineta, vineta_id_prp, vineta_unidades, vineta_confirmada,
                     costo_unidad, costo_confirmado, proveedor_nombre, proveedor_nit, compra_registro_id, primera_entrada,
                     precio_retenido)
  SELECT DISTINCT ON (product_id, lote) product_id, lote, origen, vence, vineta, id_prp, unidades_pres, vineta IS NOT NULL,
         costo, costo IS NOT NULL, prov_nom, prov_nit, registro_id, fecha, precio_retenido
  FROM _lc ORDER BY product_id, lote, fecha DESC, registro_id DESC
  ON CONFLICT (product_id, lote) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- Lotes que ya existían: la última compra de ese lote manda.
  UPDATE lotes t SET
    vineta = x.vineta, vineta_id_prp = x.id_prp, vineta_unidades = x.unidades_pres,
    vineta_confirmada = x.vineta IS NOT NULL,
    costo_unidad = x.costo, costo_confirmado = x.costo IS NOT NULL,
    proveedor_nombre = x.prov_nom, proveedor_nit = x.prov_nit,
    compra_registro_id = x.registro_id, primera_entrada = coalesce(t.primera_entrada, x.fecha),
    vence = coalesce(t.vence, x.vence), precio_retenido = x.precio_retenido, updated_at = now()
  FROM (SELECT DISTINCT ON (product_id, lote) * FROM _lc ORDER BY product_id, lote, fecha DESC, registro_id DESC) x
  WHERE t.product_id = x.product_id AND t.lote = x.lote
    AND t.compra_registro_id IS DISTINCT FROM x.registro_id
    AND (t.compra_registro_id IS NULL OR t.compra_registro_id < x.registro_id);
  GET DIAGNOSTICS v_m = ROW_COUNT;
  RETURN v_n + v_m;
END $function$;

-- Los lotes retenidos y qué toca con cada uno. `accion`:
--   'subir'    → ya no queda existencia más barata: subir el Regular a `regular`.
--   'cancelar' → el precio de hoy ya no es el que se retuvo (alguien lo cambió,
--                o ya subió por otra compra): la subida no se hace.
--   (sin fila) → todavía queda existencia más barata: esperar.
CREATE OR REPLACE FUNCTION public.precios_por_lote_pendientes()
RETURNS json LANGUAGE sql STABLE
SET search_path = public, extensions AS $$
  WITH pend AS (
    SELECT l.id, l.product_id, l.vineta, l.vineta_unidades, l.precio_retenido, pp.tipo_erp, c.cargado_por,
           l.vineta / l.vineta_unidades AS pu
    FROM lotes l
    JOIN producto_presentaciones pp ON pp.id_prp = l.vineta_id_prp
    LEFT JOIN compra_registro c ON c.id = l.compra_registro_id
    WHERE l.precio_retenido IS NOT NULL AND l.vineta > 0 AND l.vineta_unidades > 0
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
$$;
REVOKE EXECUTE ON FUNCTION public.precios_por_lote_pendientes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.precios_por_lote_pendientes() TO service_role;

-- Después de subir (o cancelar): los lotes que ya llegaron a su precio se
-- sueltan; los retenidos más caros que el precio nuevo pasan a retenerse en él.
CREATE OR REPLACE FUNCTION public.precios_por_lote_resuelto(p_lote_ids bigint[], p_product_id integer, p_id_presentacion integer, p_regular numeric)
RETURNS integer LANGUAGE plpgsql
SET search_path = public, extensions AS $$
DECLARE n int;
BEGIN
  UPDATE lotes SET precio_retenido = NULL, updated_at = now() WHERE id = ANY (p_lote_ids);
  GET DIAGNOSTICS n = ROW_COUNT;
  IF p_regular IS NOT NULL THEN
    UPDATE lotes l SET precio_retenido = p_regular, updated_at = now()
      FROM producto_presentaciones pp
     WHERE pp.id_prp = l.vineta_id_prp AND l.product_id = p_product_id AND pp.tipo_erp = p_id_presentacion
       AND l.precio_retenido IS NOT NULL AND l.vineta > p_regular + 0.005;
  END IF;
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION public.precios_por_lote_resuelto(bigint[], integer, integer, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.precios_por_lote_resuelto(bigint[], integer, integer, numeric) TO service_role;

-- El cron: cada 15 minutos, y sólo llama si hay algo que subir o cancelar.
SELECT cron.schedule('precio-sigue-al-lote', '2,17,32,47 12-23,0-5 * * *', $cron$
  SELECT net.http_post(
    url     := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/precios-catalogo',
    headers := jsonb_build_object('Content-Type','application/json',
                 'Authorization','Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='sync_invoke_secret')),
    body    := '{"accion":"subir_por_lote"}'::jsonb,
    timeout_milliseconds := 150000)
  WHERE public.erp_conectado('catalogo')
    AND json_array_length(public.precios_por_lote_pendientes()) > 0;
$cron$);
