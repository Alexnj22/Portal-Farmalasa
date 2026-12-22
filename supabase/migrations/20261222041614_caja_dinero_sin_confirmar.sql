-- El juez único del dinero sin confirmar de una sucursal (regla del usuario,
-- 2026-12-21): «No deben de quedar ningún tipo de salida pendiente en un
-- corte. … no se puede finalizar un corte si hay algo pendiente de ese día con
-- las salidas, entradas o algún movimiento de dinero.»
--
-- Lo leen el corte C, el cierre Z, el cierre automático y la pantalla. Cada
-- fila dice qué es (`clase`), dónde se resuelve (`donde`) y el último motivo
-- conocido (`aviso`). Nunca una lista de tipos de movimiento: lo vivo y sin
-- confirmar de cualquier tipo entra solo.
--
-- Alcance:
--   p_apertura  → los movimientos de esa apertura de la caja;
--   p_fecha     → lo que no es un movimiento (cobros, abonos, solventaciones,
--                 correcciones) de ese día en la sucursal. Por defecto, hoy;
--   los dos NULL → todo lo vivo de la sucursal, de cualquier día (la lista de
--                 Mi caja), con `estado` 'dia_cerrado' para lo de un día ya
--                 cerrado.
--   p_freno     → true para frenar un corte: cuenta desde el segundo cero. En
--                 false (la pantalla) lo que lleva menos de 3 min se calla,
--                 para no parpadear con cada cobro normal.
--
-- SECURITY DEFINER porque cada tabla tiene su permiso (caja_vales, ventas,
-- cuentas_por_cobrar): con INVOKER cada cargo vería otra lista. Exige lo mismo
-- que la policy de lectura de caja_movimientos_portal.
SET lock_timeout = '5s';

ALTER TABLE public.caja_movimientos_portal ADD COLUMN IF NOT EXISTS envio_aviso text;
COMMENT ON COLUMN public.caja_movimientos_portal.envio_aviso IS
  'El último motivo de rechazo o duda al mandarlo a la caja (texto corto que ve el personal). Lo escribe operar-caja.';

CREATE INDEX IF NOT EXISTS caja_movimientos_portal_sin_numero_idx
  ON public.caja_movimientos_portal (branch_id, erp_apertura_id)
  WHERE anulado_at IS NULL AND erp_movimiento_id IS NULL;

CREATE OR REPLACE FUNCTION public.caja_dinero_sin_confirmar(
  p_branch_id bigint, p_apertura integer DEFAULT NULL, p_fecha date DEFAULT NULL, p_freno boolean DEFAULT false)
RETURNS json
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_todo boolean := p_apertura IS NULL AND p_fecha IS NULL;
  v_dia date := coalesce(p_fecha, v_hoy);
  -- Lo que nació después de esto todavía no se enseña en la pantalla.
  v_quieto timestamptz := CASE WHEN p_freno THEN 'infinity'::timestamptz ELSE now() - interval '3 minutes' END;
BEGIN
  -- Sin sesión (el cron, la base) o con la llave de servicio no se pregunta.
  IF coalesce(auth.role(), 'postgres') NOT IN ('service_role', 'postgres') AND NOT (
       (SELECT public.auth_has_module_permission('cortes_caja', 'can_view'))
       AND ((SELECT public.auth_module_scope('cortes_caja')) = 'ALL'
            OR p_branch_id = (SELECT public.auth_employee_branch_id()))) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED' USING ERRCODE = '42501';
  END IF;

  RETURN (
  WITH z AS (
    SELECT DISTINCT fecha FROM public.cortes_caja
    WHERE branch_id = p_branch_id AND tipo = 'Z' AND estado <> 'DESCARTADO'
  ),
  movs AS (
    SELECT 'movimiento'::text AS clase, m.id::text AS id, m.id AS movimiento, m.tipo, m.monto, m.concepto,
           CASE WHEN coalesce(m.clave_envio, '') LIKE 'bono-%' THEN 'bonos' ELSE 'mi_caja' END AS donde,
           m.envio_aviso AS aviso, coalesce(m.registrado_at, m.created_at) AS registrado_at,
           m.envio_intentado_at AS intentado_at, m.fecha,
           m.clave_envio, m.tipo_codigo, m.recibido_texto, m.registrado_por, m.bolsa_operacion_id
    FROM public.caja_movimientos_portal m
    WHERE m.branch_id = p_branch_id AND m.anulado_at IS NULL AND m.erp_movimiento_id IS NULL
      AND coalesce(m.forma_pago, 'EFECTIVO') = 'EFECTIVO'
      -- Un bono que el jefe de sucursal ya confirmó a mano («sí salió»,
      -- `resolver_pago_bono_sin_confirmar`) queda sin número y está resuelto.
      AND NOT EXISTS (SELECT 1 FROM public.promocion_pago b WHERE b.movimiento_id = m.id AND b.estado = 'pagado')
      AND (v_todo OR m.erp_apertura_id = p_apertura OR (p_apertura IS NULL AND m.fecha = v_dia))
  ),
  correcciones AS (
    -- Una corrección a EFECTIVO que ya se intentó mandar y no tiene número:
    -- el ingreso pudo haber entrado a la caja (las 4 de tarjeta viejas con
    -- `envio_intentado_at` no tienen solicitud pendiente y no cuentan).
    SELECT 'correccion'::text, a.id::text, m.id, 'ENTRADA'::text, m.monto, m.concepto, 'solicitudes'::text,
           m.envio_aviso, a.created_at, m.envio_intentado_at, (m.envio_intentado_at AT TIME ZONE 'America/El_Salvador')::date,
           m.clave_envio, m.tipo_codigo, m.recibido_texto, m.registrado_por, m.bolsa_operacion_id
    FROM public.approval_requests a
    JOIN public.caja_movimientos_portal m ON m.id = (a.metadata->>'movimiento_portal')::bigint
    WHERE a.type = 'CAJA_MOVIMIENTO_CHANGE' AND a.status = 'PENDING'
      AND a.metadata->>'que' = 'FORMA' AND a.metadata->>'forma_nueva' = 'EFECTIVO'
      AND m.branch_id = p_branch_id AND m.anulado_at IS NULL AND m.erp_movimiento_id IS NULL
      AND m.envio_intentado_at IS NOT NULL
      AND (v_todo OR (m.envio_intentado_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  cobros_credito AS (
    -- Un envío a un crédito que nunca terminó. Todo por `created_at`: al
    -- retomarlo cambia `tomado_at`, y con él cada toque lo escondería otro rato
    -- y le cambiaría el día.
    SELECT 'cobro_credito'::text, e.clave, NULL::bigint, 'ENTRADA'::text,
           (SELECT sum((c->>'monto')::numeric) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.plan->'cobros') = 'array' THEN e.plan->'cobros' ELSE '[]'::jsonb END) c),
           'Cobro de crédito'::text,
           CASE WHEN e.clave LIKE 'correccion:%' THEN 'solicitudes'
                WHEN e.created_at < now() - interval '30 minutes' AND e.tomado_at < now() - interval '10 minutes' THEN 'resolver'
                WHEN e.clave LIKE 'resolver:%' THEN 'solicitudes'
                ELSE 'cuentas_por_cobrar' END,
           CASE WHEN e.clave LIKE 'correccion:%' THEN 'Corrección de un abono sin terminar: vuelve a aprobarla en Solicitudes.'
                ELSE 'Abono a crédito sin terminar. No lo cobres otra vez.' END, e.created_at, e.tomado_at, (e.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, NULL::text, NULL::text, e.tomado_por, NULL::bigint
    FROM public.creditos_cobro_envios e
    WHERE e.branch_id = p_branch_id AND e.estado = 'en_curso' AND e.created_at < v_quieto
      AND (v_todo OR (e.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  abonos_por_reponer AS (
    SELECT 'abono_por_reponer'::text, r.id::text, NULL::bigint, 'ENTRADA'::text, r.monto, ('Abono por reponer · crédito ' || r.credito_erp),
           'cuentas_por_cobrar'::text, left(r.ultimo_error, 200), r.created_at, r.ultimo_intento_at, (r.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::bigint
    FROM public.creditos_abonos_por_reponer r
    WHERE r.branch_id = p_branch_id AND r.repuesto_at IS NULL AND r.cerrado_at IS NULL
      AND (v_todo OR (r.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  cobros_mostrador AS (
    -- Un cobro en mostrador a medias: sin terminar hace más de 3 min, incierto,
    -- o finalizado con abonos que siguen aplicándose.
    -- Con abonos a medias la clase es otra: se resuelve anotando los abonos
    -- (creditos-erp `resolver_abonos_mostrador`), no diciendo si se cobró.
    SELECT CASE WHEN k.estado = 'finalizada' THEN 'abonos_mostrador' ELSE 'cobro_mostrador' END::text, k.id::text, NULL::bigint, 'ENTRADA'::text, k.total, ('Cobro de la preventa ' || coalesce(k.numero, k.preventa_id::text)),
           CASE WHEN k.estado = 'guardada' THEN 'cobro'
                WHEN k.estado = 'finalizada' THEN CASE WHEN k.created_at < now() - interval '30 minutes' AND k.updated_at < now() - interval '3 minutes' THEN 'resolver' ELSE 'cuentas_por_cobrar' END
                WHEN k.updated_at > now() - interval '30 minutes'
                     AND NOT (jsonb_typeof(k.detalle->'mixto') = 'array'
                              AND EXISTS (SELECT 1 FROM jsonb_array_elements(k.detalle->'mixto') x WHERE x->>'pago' <> 'credito'))
                  THEN 'automatico'
                ELSE 'resolver' END,
           CASE WHEN k.estado = 'finalizada' THEN 'Los abonos de este cobro quedaron a medias. No los cobres otra vez.' ELSE left(k.error, 200) END, k.created_at, k.updated_at, (k.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, NULL::text, NULL::text, k.empleado_id, NULL::bigint
    FROM public.cobro_kiosco_cobros k
    WHERE k.branch_id = p_branch_id
      AND ((k.estado IN ('cobrando', 'guardada', 'finalizando') AND k.updated_at < v_quieto)
           OR k.estado = 'incierta'
           -- `abonos_en_curso` es un OBJETO y se quita al terminar: que exista basta.
           OR (k.estado = 'finalizada' AND k.respuestas ? 'abonos_en_curso' AND k.updated_at < v_quieto))
      AND (v_todo OR (k.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  solventaciones AS (
    -- Una solventación a medias: la venta nueva sin terminar, incierta, o al
    -- contado sin su vale (el vale, cuando existe, sale arriba como movimiento).
    SELECT 'solventacion'::text, s.id::text, s.vale_mov_id, 'SALIDA'::text, coalesce(s.total_caja, s.total), ('Solventación de la venta ' || coalesce(s.numero, s.invoice_id::text)),
           CASE WHEN s.estado IN ('cobrando', 'incierta') AND s.externo_id IS NOT NULL
                     AND s.updated_at > now() - interval '30 minutes' THEN 'automatico'
                WHEN s.estado IN ('cobrando', 'incierta', 'enviando_venta') THEN 'resolver'
                ELSE 'ventas' END, left(s.error, 200), s.created_at, s.updated_at, (s.created_at AT TIME ZONE 'America/El_Salvador')::date,
           NULL::text, NULL::text, NULL::text, s.employee_id, NULL::bigint
    FROM public.solventaciones s
    WHERE s.branch_id = p_branch_id
      AND ((s.estado IN ('cargada', 'enviando_venta', 'en_caja', 'cobrando', 'guardada') AND s.updated_at < v_quieto)
           OR s.estado = 'incierta'
           OR (s.estado = 'finalizada' AND s.pago = 'contado' AND s.vale_mov_id IS NULL))
      AND (v_todo OR (s.created_at AT TIME ZONE 'America/El_Salvador')::date = v_dia)
  ),
  todo AS (
    SELECT * FROM movs UNION ALL SELECT * FROM correcciones UNION ALL SELECT * FROM cobros_credito
    UNION ALL SELECT * FROM abonos_por_reponer UNION ALL SELECT * FROM cobros_mostrador UNION ALL SELECT * FROM solventaciones
  )
  SELECT coalesce(json_agg(json_build_object(
      'clase', t.clase, 'id', t.id, 'movimiento', t.movimiento, 'tipo', t.tipo, 'monto', t.monto,
      'concepto', t.concepto, 'donde', t.donde, 'aviso', t.aviso,
      'registrado_at', t.registrado_at, 'intentado_at', t.intentado_at, 'fecha', t.fecha,
      'clave_envio', t.clave_envio, 'tipo_codigo', t.tipo_codigo, 'recibido_texto', t.recibido_texto,
      'registrado_por', CASE WHEN t.registrado_por IS NULL THEN NULL
                             ELSE json_build_object('id', t.registrado_por, 'nombre', (SELECT e.name FROM public.employees e WHERE e.id = t.registrado_por)) END,
      'operacion_bolsa', CASE WHEN t.bolsa_operacion_id IS NULL THEN NULL ELSE (
          SELECT json_build_object('id', o.id, 'folio', o.folio, 'monto', o.monto,
            'repartos', (SELECT coalesce(json_agg(json_build_object('bolsa', b.id, 'folio', b.folio, 'monto', bm.monto, 'estado', b.estado) ORDER BY bm.id), '[]'::json)
                         FROM public.bolsas_movimientos bm JOIN public.bolsas b ON b.id = bm.bolsa_id
                         WHERE bm.operacion_id = o.id AND bm.anulado_at IS NULL))
          FROM public.bolsas_operaciones o WHERE o.id = t.bolsa_operacion_id) END,
      'estado', CASE WHEN t.fecha < v_hoy OR t.fecha IN (SELECT fecha FROM z) THEN 'dia_cerrado' ELSE 'sin_confirmar' END
    ) ORDER BY t.registrado_at), '[]'::json)
  FROM todo t);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.caja_dinero_sin_confirmar(bigint, integer, date, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_dinero_sin_confirmar(bigint, integer, date, boolean) TO authenticated, service_role;

-- La lista de Mi caja (D2): un FILTRO del juez, no un juez aparte. Las
-- salidas que se mandaron a la caja y no se sabe si salieron; los bonos van en
-- Bonos de promoción.
CREATE OR REPLACE FUNCTION public.caja_salidas_sin_confirmar(p_branch_id bigint)
RETURNS json
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
  SELECT coalesce(json_agg(json_build_object(
           'movimiento', (f->>'movimiento')::bigint, 'clave_envio', f->>'clave_envio',
           'monto', (f->>'monto')::numeric, 'concepto', f->>'concepto', 'tipo_codigo', f->>'tipo_codigo',
           'recibido_texto', f->>'recibido_texto', 'registrado_por', f->'registrado_por',
           'registrado_at', f->>'registrado_at', 'intentado_at', f->>'intentado_at',
           'operacion_bolsa', f->'operacion_bolsa', 'aviso', f->>'aviso', 'estado', f->>'estado')), '[]'::json)
  FROM json_array_elements(public.caja_dinero_sin_confirmar(p_branch_id)) f
  WHERE f->>'clase' = 'movimiento' AND f->>'tipo' = 'SALIDA' AND f->>'donde' = 'mi_caja'
    AND f->>'intentado_at' IS NOT NULL;
$$;
REVOKE EXECUTE ON FUNCTION public.caja_salidas_sin_confirmar(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caja_salidas_sin_confirmar(bigint) TO authenticated, service_role;

-- ── La marca del abono (decisión del usuario 2026-12-21) ──────────────────
-- Cada envío de cobro de crédito tiene un número propio: el efectivo va a la
-- caja con num_doc «PORTAL A{id}», y `plan` guarda la marca, qué se iba a cobrar
-- y los ids de abonos que cada crédito tenía antes de abonar.
-- Todo se escribe ANTES de tocar la caja; al retomar un envío cortado, si con eso no se puede saber, no se abona.
ALTER TABLE public.creditos_cobro_envios ADD COLUMN IF NOT EXISTS id bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE public.creditos_cobro_envios ADD COLUMN IF NOT EXISTS plan jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS creditos_cobro_envios_id_key ON public.creditos_cobro_envios (id);
COMMENT ON COLUMN public.creditos_cobro_envios.plan IS
  '{marca, documento, ids_antes:{credito:[ids]}, cobros:[{credito,monto,forma}], quien}. Lo escribe creditos-erp antes de abonar; lo lee al retomar (abonoAlRetomar).';

-- El mismo abono de la caja no se anota dos veces (en prod no hay repetidos).
CREATE UNIQUE INDEX IF NOT EXISTS creditos_abonos_portal_erp_abono_uq
  ON public.creditos_abonos_portal (branch_id, erp_abono_id)
  WHERE erp_abono_id IS NOT NULL AND anulado_at IS NULL;

-- La purga de `creditos_cobro_tomar` borraba también los envíos SIN terminar:
-- con la fila se iba la marca, y el mismo cobro volvía a nacer «nuevo». Cuerpo
-- vivo, con `AND estado = 'hecho'`.
CREATE OR REPLACE FUNCTION public.creditos_cobro_tomar(p_clave text, p_branch_id integer, p_tomado_por uuid, p_vencido_seg integer DEFAULT 600)
 RETURNS json
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_fila public.creditos_cobro_envios;
BEGIN
    IF coalesce(btrim(p_clave), '') = '' THEN
        RAISE EXCEPTION 'falta la clave del envío';
    END IF;

    DELETE FROM public.creditos_cobro_envios
     WHERE created_at < now() - interval '90 days' AND estado = 'hecho';

    INSERT INTO public.creditos_cobro_envios (clave, branch_id, tomado_por)
    VALUES (p_clave, p_branch_id, p_tomado_por)
    ON CONFLICT (clave) DO NOTHING;
    IF FOUND THEN
        RETURN json_build_object('tomado', true, 'retomado', false);
    END IF;

    SELECT * INTO v_fila FROM public.creditos_cobro_envios
     WHERE clave = p_clave FOR UPDATE;

    IF v_fila.estado = 'hecho' THEN
        RETURN json_build_object('tomado', false, 'estado', 'hecho',
                                 'respuesta', v_fila.respuesta);
    END IF;

    IF v_fila.tomado_at < now() - make_interval(secs => greatest(coalesce(p_vencido_seg, 600), 60)) THEN
        UPDATE public.creditos_cobro_envios
           SET tomado_at = now(), tomado_por = p_tomado_por
         WHERE clave = p_clave;
        RETURN json_build_object('tomado', true, 'retomado', true,
                                 'desde', v_fila.created_at);
    END IF;

    RETURN json_build_object('tomado', false, 'estado', 'en_curso',
        'hace_seg', floor(extract(epoch FROM now() - v_fila.tomado_at))::integer);
END;
$function$;

-- ── El paso del tick (decisión del usuario 2026-12-21) ─────────────────────
-- ¿Hay algo que el servidor pueda confirmar solo? Barato: dos índices
-- parciales casi siempre vacíos. Sin pendientes, el tick no llama a nadie.
CREATE INDEX IF NOT EXISTS cobro_kiosco_cobros_por_confirmar_idx
  ON public.cobro_kiosco_cobros (updated_at) WHERE estado IN ('cobrando', 'finalizando', 'incierta');
CREATE INDEX IF NOT EXISTS solventaciones_por_confirmar_idx
  ON public.solventaciones (updated_at) WHERE estado IN ('cobrando', 'incierta') AND externo_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.caja_hay_por_confirmar()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
  -- Cada minuto hasta los 32 min (a los 30 se avisa); después, cada 10. Los
  -- mismos 32 de `CADA_MINUTO_HASTA` en la función: se mueven juntos.
  SELECT EXISTS (SELECT 1 FROM public.cobro_kiosco_cobros
                  WHERE estado IN ('cobrando', 'finalizando', 'incierta')
                    AND updated_at < now() - interval '3 minutes'
                    AND updated_at > now() - CASE WHEN extract(minute FROM now())::int % 10 = 0 THEN interval '24 hours' ELSE interval '32 minutes' END)
      OR EXISTS (SELECT 1 FROM public.solventaciones
                  WHERE estado IN ('cobrando', 'incierta') AND externo_id IS NOT NULL
                    AND updated_at < now() - interval '3 minutes'
                    AND updated_at > now() - CASE WHEN extract(minute FROM now())::int % 10 = 0 THEN interval '24 hours' ELSE interval '32 minutes' END);
$$;
REVOKE EXECUTE ON FUNCTION public.caja_hay_por_confirmar() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.caja_hay_por_confirmar() TO service_role;

-- El trabajo vive APAGADO en cron.job y lo corre cron_tick_minuto (mismo
-- modelo que conteo-caja-cada-minuto): ningún backend de pg_cron de más.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'confirmar-pendientes-caja') THEN
    PERFORM cron.schedule('confirmar-pendientes-caja', '* * * * *', $cmd$
  SELECT net.http_post(
      url     := 'https://sacecdkdmsdvgqnrsett.supabase.co/functions/v1/confirmar-pendientes-caja',
      headers := jsonb_build_object(
                   'Content-Type', 'application/json',
                   'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets
                                                   WHERE name = 'sync_invoke_secret')),
      body    := '{}'::jsonb,
      timeout_milliseconds := 10000)
  WHERE public.caja_hay_por_confirmar();
  $cmd$);
  END IF;
  PERFORM cron.alter_job(jobid, active := false) FROM cron.job WHERE jobname = 'confirmar-pendientes-caja';
END $$;

-- cron_tick_minuto: el mismo cuerpo vivo (md5 f118bfe7…) con un trabajo más.
CREATE OR REPLACE FUNCTION public.cron_tick_minuto()
 RETURNS json
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  -- El orden es el de ejecución. Agregar uno: que sólo encole con net.http_post,
  -- sumarlo acá, apagar su fila y marcarlo `via: 'tick-minuto'` en el manifiesto
  -- de gate:eficiencia.
  c_trabajos CONSTANT text[] := ARRAY[
    'sync-dte-inv-all-1min', 'puntos-motor-1min', 'refresh-inv-mv-2min',
    'conteo-caja-cada-minuto', 'continuar-traslados-pedido',
    'avisos-clientes-minuto', 'wallet-pases-minuto',
    -- Sólo llama si `caja_hay_por_confirmar()` (2026-12-21).
    'confirmar-pendientes-caja'];
  -- now() es el arranque de la transacción: el minuto en que pg_cron disparó.
  v_t timestamptz := now();
  r record;
  v_res jsonb := '{}'::jsonb;
  v_coincide boolean;
BEGIN
  -- Falla segura en el entorno de pruebas: allá las siete filas están APAGADAS
  -- (las apaga la semilla 20260903185033 y mantener_al_dia.mjs porque llaman a
  -- producción), así que el freno de «activa = corre aparte» no las protege. Se
  -- despacha sólo en una base con la llave para llamar afuera — el mismo
  -- criterio que usa esa semilla.
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets
                  WHERE name = 'admin_invoke_secret'
                    AND coalesce(length(decrypted_secret), 0) > 20) THEN
    RETURN json_build_object('sin_llave', true);
  END IF;

  -- Ningún trabajo puede quedarse esperando un lock y atrasar a los demás.
  PERFORM set_config('lock_timeout', '5s', true);

  FOR r IN
    SELECT t.nombre, j.schedule, j.command, j.active
      FROM unnest(c_trabajos) WITH ORDINALITY AS t(nombre, orden)
      LEFT JOIN cron.job j ON j.jobname = t.nombre
     ORDER BY t.orden
  LOOP
    IF r.command IS NULL THEN
      v_res := v_res || jsonb_build_object(r.nombre, 'no_existe');
      RAISE WARNING 'tick-minuto: el trabajo % no existe en cron.job', r.nombre;
      CONTINUE;
    END IF;
    IF r.active THEN
      -- Lo corre pg_cron por su cuenta: correrlo acá sería la doble corrida.
      v_res := v_res || jsonb_build_object(r.nombre, 'corre_aparte');
      CONTINUE;
    END IF;
    v_coincide := public.cron_horario_coincide(r.schedule, v_t);
    IF v_coincide IS NULL THEN
      v_res := v_res || jsonb_build_object(r.nombre, 'horario_no_entendido');
      RAISE WARNING 'tick-minuto: no entiendo el horario «%» de %', r.schedule, r.nombre;
      CONTINUE;
    END IF;
    IF NOT v_coincide THEN
      v_res := v_res || jsonb_build_object(r.nombre, 'fuera_de_horario');
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE r.command;
      v_res := v_res || jsonb_build_object(r.nombre, 'ok');
    EXCEPTION WHEN OTHERS THEN
      -- Se deshace SÓLO este trabajo; los demás corren igual.
      v_res := v_res || jsonb_build_object(r.nombre, 'error: ' || left(SQLERRM, 200));
      RAISE WARNING 'tick-minuto: % falló: %', r.nombre, SQLERRM;
    END;
  END LOOP;
  RETURN v_res::json;
END;
$function$;
