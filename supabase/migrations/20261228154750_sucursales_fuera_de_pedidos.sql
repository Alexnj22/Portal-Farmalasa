-- La marca `en_pedidos` de cada sucursal y sus permisos de lectura.
SET lock_timeout = '5s';

ALTER TABLE public.erp_sucursal_map ADD COLUMN IF NOT EXISTS en_pedidos boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.erp_sucursal_map.en_pedidos IS 'false: fuera de pedidos; su Mín/Máx no suma a Bodega ni se recalcula. Al cambiarlo hay que publicar todas para rehacer Bodega.';
UPDATE public.erp_sucursal_map m SET en_pedidos = false
  FROM public.branches b WHERE b.id = m.branch_id AND b.oculta AND m.en_pedidos;

CREATE OR REPLACE FUNCTION public.erp_sin_pedidos()
 RETURNS integer[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(array_agg(erp_sucursal_id), '{}'::integer[]) FROM public.erp_sucursal_map WHERE NOT en_pedidos;
$function$;
REVOKE EXECUTE ON FUNCTION public.erp_sin_pedidos() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_sin_pedidos() TO authenticated, service_role;

-- Permisos de lectura por sucursal.
CREATE OR REPLACE FUNCTION public.erp_ocultas_para_mi()
 RETURNS integer[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE WHEN public.puede_ver_reportes_privados() THEN '{}'::integer[]
              ELSE coalesce((SELECT array_agg(m.erp_sucursal_id) FROM public.erp_sucursal_map m
                              JOIN public.branches b ON b.id = m.branch_id WHERE b.oculta), '{}'::integer[]) END;
$function$;
REVOKE EXECUTE ON FUNCTION public.erp_ocultas_para_mi() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erp_ocultas_para_mi() TO authenticated, service_role;

DROP POLICY IF EXISTS sucursal_oculta ON public.product_stock_params;
CREATE POLICY sucursal_oculta ON public.product_stock_params AS RESTRICTIVE FOR ALL TO authenticated
  USING (erp_sucursal_id <> ALL ((SELECT public.erp_ocultas_para_mi())::integer[]));
DROP POLICY IF EXISTS sucursal_oculta ON public.product_stock_params_history;
CREATE POLICY sucursal_oculta ON public.product_stock_params_history AS RESTRICTIVE FOR ALL TO authenticated
  USING (erp_sucursal_id <> ALL ((SELECT public.erp_ocultas_para_mi())::integer[]));
DROP POLICY IF EXISTS sucursal_oculta ON public.minmax_change_requests;
CREATE POLICY sucursal_oculta ON public.minmax_change_requests AS RESTRICTIVE FOR ALL TO authenticated
  USING (erp_sucursal_id <> ALL ((SELECT public.erp_ocultas_para_mi())::integer[]));

CREATE OR REPLACE FUNCTION pg_temp.cambia(p_fn text, p_final text, VARIADIC p text[]) RETURNS void LANGUAGE plpgsql AS $h$
-- Cambia texto de la función viva: de tres en tres, lo que hay, lo que queda y cuántas veces.
-- Si la función ya tiene la huella final, no hace nada.
DECLARE d text := pg_get_functiondef(to_regproc('public.' || p_fn)); i int := 1;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regproc('public.' || p_fn)) = p_final THEN RETURN; END IF;
  WHILE i < array_length(p, 1) LOOP
    IF (length(d) - length(replace(d, p[i], ''))) / length(p[i]) <> p[i + 2]::int THEN RAISE EXCEPTION '% no es la esperada: %', p_fn, left(p[i], 80); END IF;
    d := replace(d, p[i], p[i + 1]); i := i + 3;
  END LOOP;
  EXECUTE d;
END $h$;

SELECT pg_temp.cambia('sync_bodega_draft_from_branch_stmt', 'a82fef74d864daa11eadaa5ebec43ef6',
 $a$  v_count integer;
BEGIN$a$,
 $a$  v_count integer;
  -- Las que están fuera de pedidos no suman a Bodega.
  v_fuera integer[] := public.erp_sin_pedidos();
BEGIN$a$, '1',
 $a$FROM new_rows WHERE erp_sucursal_id != 6;$a$,
 $a$FROM new_rows WHERE erp_sucursal_id != 6 AND erp_sucursal_id <> ALL (v_fuera);$a$, '1',
 $a$    WHERE n.erp_sucursal_id != 6
$a$,
 $a$    WHERE n.erp_sucursal_id != 6
      AND n.erp_sucursal_id <> ALL (v_fuera)
$a$, '1',
 $a$    WHERE psp.erp_sucursal_id != 6
$a$,
 $a$    WHERE psp.erp_sucursal_id != 6
      AND psp.erp_sucursal_id <> ALL (v_fuera)
$a$, '1');

SELECT pg_temp.cambia('publish_stock_params', 'd0a393cb9ca29a12f305ac74d83cc135',
 $a$  v_now          TIMESTAMPTZ := NOW();
$a$,
 $a$  v_now          TIMESTAMPTZ := NOW();
  -- Las que están fuera de pedidos no suman a Bodega ni entran al barrido de
  -- todas; se publican sólo nombrándolas.
  v_fuera        INTEGER[] := public.erp_sin_pedidos();
$a$, '1',
 $a$  -- Cuántas deja quietas el barrido$a$,
 $a$  IF (SELECT auth.role()) IS DISTINCT FROM 'service_role'
     AND p_erp_sucursal_id = ANY (public.erp_ocultas_para_mi()) THEN
    RAISE EXCEPTION 'BRANCH_SCOPE_DENIED: esa sucursal no está en tu lista';
  END IF;

  -- Cuántas deja quietas el barrido$a$, '1',
 $a$AND (p_erp_sucursal_id IS NULL OR psp.erp_sucursal_id = p_erp_sucursal_id)$a$,
 $a$AND (psp.erp_sucursal_id = p_erp_sucursal_id
           OR (p_erp_sucursal_id IS NULL AND psp.erp_sucursal_id <> ALL (v_fuera)))$a$, '2',
 $a$  IF p_erp_sucursal_id IS DISTINCT FROM 6 THEN$a$,
 $a$  IF p_erp_sucursal_id IS DISTINCT FROM 6
     AND (p_erp_sucursal_id = ANY (v_fuera)) IS NOT TRUE THEN$a$, '1',
 $a$      WHERE s.erp_sucursal_id != 6
$a$,
 $a$      WHERE s.erp_sucursal_id != 6
        AND s.erp_sucursal_id <> ALL (v_fuera)
$a$, '1');

SELECT pg_temp.cambia('discard_stock_drafts', '2590e21218784dd70cf9c9be6f636477',
 $a$  UPDATE product_stock_params
$a$,
 $a$  IF p_erp_sucursal_id = ANY (public.erp_ocultas_para_mi()) THEN
    RAISE EXCEPTION 'BRANCH_SCOPE_DENIED: esa sucursal no está en tu lista';
  END IF;

  UPDATE product_stock_params
$a$, '1');

SELECT pg_temp.cambia('calculate_stock_params', '55f9ea225dcfe0588f3097b091ebbad0',
 $a$(p_erp_sucursal_id IS NULL OR erp_sucursal_id = p_erp_sucursal_id)$a$,
 $a$(erp_sucursal_id = p_erp_sucursal_id OR (p_erp_sucursal_id IS NULL AND erp_sucursal_id <> ALL (v_fuera)))$a$, '5',
 $a$(p_erp_sucursal_id IS NULL OR bm.esid = p_erp_sucursal_id)$a$,
 $a$(bm.esid = p_erp_sucursal_id OR (p_erp_sucursal_id IS NULL AND bm.esid <> ALL (v_fuera)))$a$, '1',
 $a$(p_erp_sucursal_id IS NULL OR id.erp_sucursal_id = p_erp_sucursal_id)$a$,
 $a$(id.erp_sucursal_id = p_erp_sucursal_id OR (p_erp_sucursal_id IS NULL AND id.erp_sucursal_id <> ALL (v_fuera)))$a$, '4',
 $a$(p_erp_sucursal_id IS NULL OR m.erp_sucursal_id = p_erp_sucursal_id)$a$,
 $a$(m.erp_sucursal_id = p_erp_sucursal_id OR (p_erp_sucursal_id IS NULL AND m.erp_sucursal_id <> ALL (v_fuera)))$a$, '1',
 $a$(p_erp_sucursal_id IS NULL OR psp.erp_sucursal_id = p_erp_sucursal_id)$a$,
 $a$(psp.erp_sucursal_id = p_erp_sucursal_id OR (p_erp_sucursal_id IS NULL AND psp.erp_sucursal_id <> ALL (v_fuera)))$a$, '1',
 $a$  v_retirados_limpios integer := 0;
BEGIN$a$,
 $a$  v_retirados_limpios integer := 0;
  v_fuera         integer[] := public.erp_sin_pedidos();
BEGIN$a$, '1',
 $a$  SET LOCAL work_mem = '128MB';
$a$,
 $a$  -- Fuera de pedidos no hay ventas con qué calcular: el Mín/Máx se revisa y se
  -- publica a mano.
  IF p_erp_sucursal_id = ANY (v_fuera) THEN
    RETURN jsonb_build_object('ok', false, 'skipped', true, 'reason', 'sin_ventas_propias',
                              'erp_sucursal_id', p_erp_sucursal_id);
  END IF;

  SET LOCAL work_mem = '128MB';
$a$, '1');

SELECT pg_temp.cambia('get_stock_analysis', 'a2a7d63c5eaeea1ddddd551d302799df',
 $a$    WHERE erp_sucursal_id != 6 AND draft_status = 'pending'$a$,
 $a$    WHERE erp_sucursal_id != 6 AND draft_status = 'pending'
      AND erp_sucursal_id <> ALL ((SELECT public.erp_sin_pedidos())::integer[])$a$, '1');

SELECT pg_temp.cambia('get_draft_cost_estimate', 'e43c70b6bdd20339e0bd7e10887b2e08',
 $a$     OR (coalesce((SELECT public.auth_module_scope$a$,
 $a$     OR p_erp_sucursal_id = ANY (public.erp_ocultas_para_mi())
     OR (coalesce((SELECT public.auth_module_scope$a$, '1');

SELECT pg_temp.cambia('cola_carga_productos', 'a0622bcd8a78f545183e63b4bfd1f433',
 $a$FROM public.product_stock_params GROUP BY 1$a$,
 $a$FROM public.product_stock_params
         WHERE erp_sucursal_id <> ALL ((SELECT public.erp_sin_pedidos())::integer[]) GROUP BY 1$a$, '1');

SELECT pg_temp.cambia('procesar_cambios_de_factor', '465c8ef5530687fb24816efc57119643',
 $a$  p            record;
BEGIN$a$,
 $a$  p            record;
  -- Las que están fuera de pedidos no tienen ventas con qué convertir ni recalcular.
  v_fuera      integer[] := public.erp_sin_pedidos();
  v_fuera_n    integer := 0;
  v_revisar    integer[];
BEGIN$a$, '1',
 $a$   WHERE erp_product_id = ANY(COALESCE(v_ajustados, '{}'));
$a$,
 $a$   WHERE erp_product_id = ANY(COALESCE(v_ajustados, '{}'))
     AND erp_sucursal_id <> ALL (v_fuera);

  -- 1b. Las sucursales fuera de pedidos: su Mín/Máx cambia de unidad con el
  --     de→a del catálogo. Con las ventas de la red no: una de hace meses lo
  --     convertiría dos veces. Si no sale UN solo tamaño, queda por revisar.
  CREATE TEMP TABLE _cf_fuera ON COMMIT DROP AS
  WITH foto AS (
    SELECT DISTINCT ON (c.erp_product_id) c.erp_product_id AS pid, c.catalogo_antes
      FROM public.cambios_de_factor c WHERE c.id = ANY(v_ids) AND c.catalogo_antes IS NOT NULL ORDER BY c.erp_product_id, c.id
  ), cat AS (
    SELECT f.pid, y.ahora::numeric / x.antes AS r
      FROM foto f
      CROSS JOIN LATERAL (SELECT e.tipo, min(e.factor) AS antes FROM jsonb_to_recordset(f.catalogo_antes) AS e(tipo text, factor int)
                           WHERE e.factor > 0 GROUP BY e.tipo HAVING min(e.factor) = max(e.factor)) x
      JOIN LATERAL (SELECT upper(trim(pre.tipo)) AS tipo, min(pp.factor) AS ahora
                      FROM public.product_precios pp JOIN public.presentaciones pre ON pre.id = pp.id_presentacion
                     WHERE pp.product_id = f.pid AND pp.activo AND pp.factor > 0 GROUP BY 1 HAVING min(pp.factor) = max(pp.factor)) y ON y.tipo = x.tipo
     WHERE x.antes <> y.ahora AND (x.antes = 1 OR y.ahora = 1)
  ), dudoso AS (
    -- La unidad cambió de tamaño en algún tipo, con varios tamaños de por medio.
    SELECT DISTINCT f.pid
      FROM foto f
      CROSS JOIN LATERAL (SELECT e.tipo, bool_or(e.factor = 1) AS u, array_agg(DISTINCT e.factor) AS fs
                            FROM jsonb_to_recordset(f.catalogo_antes) AS e(tipo text, factor int) GROUP BY e.tipo) x
      JOIN LATERAL (SELECT upper(trim(pre.tipo)) AS tipo, bool_or(pp.factor = 1) AS u, array_agg(DISTINCT pp.factor) AS fs
                      FROM public.product_precios pp JOIN public.presentaciones pre ON pre.id = pp.id_presentacion
                     WHERE pp.product_id = f.pid AND pp.activo AND pp.factor > 0 GROUP BY 1) y ON y.tipo = x.tipo
     WHERE x.fs <> y.fs AND (x.u OR y.u)
  )
  SELECT u.pid,
         CASE WHEN c.n = 1 THEN c.r END AS razon,
         EXISTS (SELECT 1 FROM dudoso d WHERE d.pid = u.pid) OR NOT EXISTS (SELECT 1 FROM foto f WHERE f.pid = u.pid) AS hubo
    FROM unnest(v_productos) u(pid)
    LEFT JOIN (SELECT pid, count(DISTINCT r) AS n, min(r) AS r FROM cat GROUP BY pid) c ON c.pid = u.pid;

  UPDATE public.product_stock_params psp SET
    min_units   = (public.par_min_max_convertido(psp.min_units,  psp.max_units,  r.razon))[1],
    max_units   = (public.par_min_max_convertido(psp.min_units,  psp.max_units,  r.razon))[2],
    draft_min   = (public.par_min_max_convertido(psp.draft_min,  psp.draft_max,  r.razon))[1],
    draft_max   = (public.par_min_max_convertido(psp.draft_min,  psp.draft_max,  r.razon))[2],
    calc_min    = (public.par_min_max_convertido(psp.calc_min,   psp.calc_max,   r.razon))[1],
    calc_max    = (public.par_min_max_convertido(psp.calc_min,   psp.calc_max,   r.razon))[2],
    manual_min  = (public.par_min_max_convertido(psp.manual_min, psp.manual_max, r.razon))[1],
    manual_max  = (public.par_min_max_convertido(psp.manual_min, psp.manual_max, r.razon))[2],
    daily_velocity     = round(psp.daily_velocity     * r.razon, 6),
    velocity_30d       = round(psp.velocity_30d       * r.razon, 6),
    draft_velocity     = round(psp.draft_velocity     * r.razon, 6),
    draft_velocity_30d = round(psp.draft_velocity_30d * r.razon, 6),
    units_sold_6m      = round(psp.units_sold_6m      * r.razon)::integer,
    draft_units_sold   = round(psp.draft_units_sold   * r.razon)::integer,
    manual_cliente_unidades = CASE WHEN psp.manual_cliente_unidades IS NULL THEN NULL
                                   ELSE GREATEST(1, round(psp.manual_cliente_unidades * r.razon))::integer END,
    updated_at  = now()
    FROM _cf_fuera r
   WHERE r.pid = psp.erp_product_id AND psp.erp_sucursal_id = ANY (v_fuera) AND r.razon IS NOT NULL AND r.razon <> 1;
  GET DIAGNOSTICS v_fuera_n = ROW_COUNT;

  SELECT array_agg(DISTINCT r.pid) INTO v_revisar
    FROM _cf_fuera r JOIN public.product_stock_params psp ON psp.erp_product_id = r.pid AND psp.erp_sucursal_id = ANY (v_fuera)
   WHERE r.razon IS NULL AND r.hubo AND COALESCE(psp.max_units, psp.draft_max) IS NOT NULL;
  IF v_revisar IS NOT NULL THEN
    INSERT INTO public.audit_logs (action, target_id, details, source)
    VALUES ('MINMAX_FACTOR_POR_REVISAR', 'fuera_de_pedidos', jsonb_build_object('productos', to_jsonb(v_revisar)), 'SYSTEM');
  END IF;

$a$, '1',
 $a$                   WHERE es_bodega = false ORDER BY 1 LOOP$a$,
 $a$                   WHERE es_bodega = false AND en_pedidos ORDER BY 1 LOOP$a$, '1',
 $a$       AND erp_sucursal_id <> 6
       AND draft_status = 'pending'$a$,
 $a$       AND erp_sucursal_id <> 6
       AND erp_sucursal_id <> ALL (v_fuera)
       AND draft_status = 'pending'$a$, '1',
 $a$    'publicado', v_pub,$a$,
 $a$    'publicado', v_pub,
    'fuera_de_pedidos', jsonb_build_object('convertidas', v_fuera_n, 'por_revisar', to_jsonb(coalesce(v_revisar, '{}'))),$a$, '1');

SELECT pg_temp.cambia('get_products_sold_no_minmax', '2e7b5a9e584509f22683020bcb69dcf6',
 $a$(p_erp_sucursal_id IS NULL OR psp.erp_sucursal_id = p_erp_sucursal_id)$a$,
 $a$(psp.erp_sucursal_id = p_erp_sucursal_id OR (p_erp_sucursal_id IS NULL AND psp.erp_sucursal_id <> ALL ((SELECT public.erp_sin_pedidos())::integer[])))$a$, '1');

SELECT pg_temp.cambia('get_stagnant_inventory_base', '013441aded7e6f2f76cb0d50abf11f1e',
 $a$(p_erp_sucursal_id IS NULL OR psp.erp_sucursal_id = p_erp_sucursal_id)$a$,
 $a$(psp.erp_sucursal_id = p_erp_sucursal_id OR (p_erp_sucursal_id IS NULL AND psp.erp_sucursal_id <> ALL ((SELECT public.erp_sin_pedidos())::integer[])))
      AND psp.erp_sucursal_id <> ALL ((SELECT public.erp_ocultas_para_mi())::integer[])$a$, '3');

SELECT pg_temp.cambia('get_inventory_cost_summary', '66a9b9b0dad716ce2425574a0313480b',
 $a$    RETURN public.get_inventory_cost_summary_base($a$,
 $a$    IF coalesce(current_setting('request.jwt.claims', true), '') <> ''
       AND (SELECT auth.role()) <> 'service_role'
       AND p_erp_sucursal_id = ANY (public.erp_ocultas_para_mi()) THEN
        RETURN NULL;
    END IF;
    RETURN public.get_inventory_cost_summary_base($a$, '1');

-- El resultado tiene que ser el revisado, letra por letra; si no, no queda nada.
DO $z$ BEGIN
  IF (SELECT md5(string_agg(md5(prosrc), '' ORDER BY proname, pronargs)) from pg_proc WHERE pronamespace='public'::regnamespace AND (proname,pronargs) IN (('erp_sin_pedidos',0),('erp_ocultas_para_mi',0),('sync_bodega_draft_from_branch_stmt',0),('publish_stock_params',3),('discard_stock_drafts',1),('calculate_stock_params',2),('get_stock_analysis',1),('get_draft_cost_estimate',1),('cola_carga_productos',3),('procesar_cambios_de_factor',0),('get_products_sold_no_minmax',1),('get_stagnant_inventory_base',1),('get_inventory_cost_summary',1))) <> '84cdf4619d92d07343acd50882917dfb'
  THEN RAISE EXCEPTION 'Las funciones no quedaron como se revisaron'; END IF;
END $z$;
