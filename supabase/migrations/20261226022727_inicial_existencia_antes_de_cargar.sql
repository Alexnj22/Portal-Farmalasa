SET lock_timeout = '5s';

-- El inventario inicial comprueba la existencia antes de cargar (2026-12-24).
-- La carga suma lo contado: con una compra o un traslado ya adentro, entraría
-- dos veces. La lectura en vivo la hace `autorizar-conteo-inicial`; aquí queda
-- anotada y sin ella no se autoriza. Una lectura vale 2 minutos.
CREATE TABLE public.conteo_caja_ubicacion_en_cero (
  conteo_id uuid PRIMARY KEY REFERENCES public.conteos_inventario (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  leida_at timestamptz,
  -- La primera carga ya empezó: lo que haya desde aquí puede ser de este conteo.
  empezo_at timestamptz
);
ALTER TABLE public.conteo_caja_ubicacion_en_cero ENABLE ROW LEVEL SECURITY;
CREATE POLICY conteo_caja_ubicacion_en_cero_servidor ON public.conteo_caja_ubicacion_en_cero FOR SELECT TO service_role USING (true);
REVOKE ALL ON public.conteo_caja_ubicacion_en_cero FROM anon, authenticated;

CREATE FUNCTION public.conteo_caja_es_inicial(p_conteo_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions AS $f$
  SELECT EXISTS (SELECT 1 FROM inventario_inicial i WHERE i.conteo_id = p_conteo_id);
$f$;

-- Dónde leer, para quien puede autorizarlo. Nulo si no es un inventario inicial.
CREATE FUNCTION public.conteo_caja_ubicacion_inicial(p_conteo_id uuid) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v_c conteos_inventario := conteo_caja_puerta(p_conteo_id, 'can_approve');
BEGIN
  IF NOT conteo_caja_es_inicial(p_conteo_id) THEN RAISE EXCEPTION 'CONTEO_NO_ENCONTRADO'; END IF;
  RETURN (SELECT json_build_object('erp_sucursal_id', m.erp_sucursal_id,
                   'ubicacion', (SELECT (u->>'id')::int FROM jsonb_array_elements(m.inv_ubicaciones) u WHERE (u->>'isVencidos')::boolean IS NOT TRUE LIMIT 1))
            FROM erp_sucursal_map m WHERE m.branch_id = v_c.branch_id);
END $f$;

-- Lo que se leyó al autorizar. Con algo adentro borra la lectura anterior.
CREATE FUNCTION public.conteo_caja_anotar_lectura(p_conteo_id uuid, p_unidades numeric) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v_empezo timestamptz;
BEGIN
  INSERT INTO conteo_caja_ubicacion_en_cero AS z (conteo_id, leida_at) VALUES (p_conteo_id, CASE WHEN p_unidades = 0 THEN now() END)
  ON CONFLICT (conteo_id) DO UPDATE SET leida_at = EXCLUDED.leida_at RETURNING z.empezo_at INTO v_empezo;
  RETURN v_empezo IS NOT NULL OR p_unidades IS NOT DISTINCT FROM 0;
END $f$;

-- Justo antes de la primera carga. Si otra corrida ya empezó, se sigue: lo
-- leído puede ser lo que ella cargó. El `FOR UPDATE` las pone en fila.
CREATE FUNCTION public.conteo_caja_empezar_inicial(p_conteo_id uuid, p_unidades numeric) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v_empezo timestamptz;
BEGIN
  INSERT INTO conteo_caja_ubicacion_en_cero (conteo_id) VALUES (p_conteo_id) ON CONFLICT DO NOTHING;
  SELECT z.empezo_at INTO v_empezo FROM conteo_caja_ubicacion_en_cero z WHERE z.conteo_id = p_conteo_id FOR UPDATE;
  IF v_empezo IS NOT NULL THEN RETURN true; END IF;
  IF p_unidades IS DISTINCT FROM 0 THEN RETURN false; END IF;
  UPDATE conteo_caja_ubicacion_en_cero SET empezo_at = clock_timestamp() WHERE conteo_id = p_conteo_id;
  RETURN true;
END $f$;

-- La existencia no cuadraba: lo que esperaba turno vuelve a pedir autorización.
CREATE FUNCTION public.conteo_caja_devolver_inicial(p_conteo_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $f$
DECLARE v_n int;
BEGIN
  UPDATE conteo_caja_ubicacion_en_cero SET leida_at = NULL WHERE conteo_id = p_conteo_id;
  UPDATE conteo_caja_movimiento SET estado = 'POR_AUTORIZAR', updated_at = now() WHERE conteo_id = p_conteo_id AND estado = 'PENDIENTE' AND sentido = 'AJUSTE';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $f$;

REVOKE EXECUTE ON FUNCTION public.conteo_caja_es_inicial(uuid), public.conteo_caja_ubicacion_inicial(uuid), public.conteo_caja_anotar_lectura(uuid, numeric),
  public.conteo_caja_empezar_inicial(uuid, numeric), public.conteo_caja_devolver_inicial(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_caja_ubicacion_inicial(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.conteo_caja_es_inicial(uuid), public.conteo_caja_ubicacion_inicial(uuid), public.conteo_caja_anotar_lectura(uuid, numeric),
  public.conteo_caja_empezar_inicial(uuid, numeric), public.conteo_caja_devolver_inicial(uuid) TO service_role;

DO $m$
DECLARE r record; v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.conteo_caja_autorizar(uuid,integer,numeric,numeric,boolean)', $a$RAISE EXCEPTION 'HAY_UN_CONTEO_MAS_NUEVO'; END IF;$a$,
     $b$RAISE EXCEPTION 'HAY_UN_CONTEO_MAS_NUEVO'; END IF;
  -- Un inventario inicial: sólo con la existencia recién leída en la caja.
  IF conteo_caja_es_inicial(p_conteo_id) AND NOT EXISTS (SELECT 1 FROM conteo_caja_ubicacion_en_cero z WHERE z.conteo_id = p_conteo_id
       AND (z.empezo_at IS NOT NULL OR z.leida_at > now() - interval '2 minutes')) THEN RAISE EXCEPTION 'FALTA_REVISAR_LA_CAJA'; END IF;$b$),
    ('public.conteo_caja_tomar()', $a$'id', m.id, 'sentido', m.sentido,$a$, $b$'id', m.id, 'inicial', public.conteo_caja_es_inicial(m.conteo_id),
    'inicial_empezo', EXISTS (SELECT 1 FROM public.conteo_caja_ubicacion_en_cero z WHERE z.conteo_id = m.conteo_id AND z.empezo_at IS NOT NULL), 'intentos', m.intentos, 'sentido', m.sentido,$b$)
  ) t(f, a, b) LOOP
    v := pg_get_functiondef(r.f::regprocedure);
    IF (length(v) - length(replace(v, r.a, ''))) / length(r.a) <> 1 THEN RAISE EXCEPTION '% cambió', r.f; END IF;
    EXECUTE replace(v, r.a, r.b);
  END LOOP;
END $m$;

NOTIFY pgrst, 'reload schema';
