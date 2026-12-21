-- Precio fijo de una promoción en la caja (decisión del usuario, 2026-12-21):
-- «mejor deja fijo ese precio y quita los otros (al terminar la promocion que
-- los vuelva a poner)».
--
-- Mientras el renglón está abierto, el producto tiene en la caja dos montos:
-- Regular = viñeta y Público = el de la promoción; Preferente, Mayoreo y
-- Mayoreo Plus van iguales a la viñeta. Se escribe por la cola de siempre
-- (`precio_cambios`, origen «promocion»), que vacía el cron
-- `empujar-precios-erp`.
--
-- Tres piezas:
--  1. La foto de antes (`promocion_historial`, evento «precios_antes») y lo
--     que se fijó («precios_fijados»: [{id_presentacion, lista, despues}]).
--  2. Al cerrar el renglón (vence o se agota), un trigger encola la foto de
--     vuelta, sólo para lo que se fijó, y anota «precios_restaurados».
--  3. El freno: mientras esté fijo, ningún otro cambio de precio de ese
--     producto entra a la cola (regla, a mano, masivo), y la subida por lote
--     espera a que termine.
SET lock_timeout = '5s';

ALTER TABLE public.precio_cambios DROP CONSTRAINT IF EXISTS precio_cambios_origen_check;
ALTER TABLE public.precio_cambios ADD CONSTRAINT precio_cambios_origen_check
  CHECK (origen = ANY (ARRAY['manual','regla_producto','regla_laboratorio','masivo','lote','promocion']));

-- ¿Tiene hoy este producto el precio fijo de una promoción? Es fijo desde
-- «precios_fijados» hasta «precios_restaurados» del mismo renglón abierto.
CREATE OR REPLACE FUNCTION public.promocion_precio_fijo_vigente(p_product_id integer)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
  SELECT r.id
  FROM public.promocion_renglon r
  JOIN public.promocion_historial f ON f.renglon_id = r.id AND f.evento = 'precios_fijados'
  WHERE r.erp_product_id = p_product_id AND r.estado = 'abierto'
    AND NOT EXISTS (SELECT 1 FROM public.promocion_historial x
                    WHERE x.renglon_id = r.id AND x.evento = 'precios_restaurados' AND x.id > f.id)
  ORDER BY f.id DESC LIMIT 1;
$$;
REVOKE EXECUTE ON FUNCTION public.promocion_precio_fijo_vigente(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promocion_precio_fijo_vigente(integer) TO authenticated, service_role;

-- El freno. Lanza (no descarta en silencio): quien guarda tiene que saber
-- que no se guardó y por qué.
CREATE OR REPLACE FUNCTION public.precio_cambios_respeta_promocion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE v_renglon bigint;
BEGIN
  IF NEW.origen = 'promocion' THEN RETURN NEW; END IF;
  v_renglon := public.promocion_precio_fijo_vigente(NEW.product_id);
  IF v_renglon IS NOT NULL THEN
    RAISE EXCEPTION 'Este producto tiene el precio fijo de una promoción. Se puede cambiar cuando la promoción termine.'
      USING ERRCODE = 'P0001', DETAIL = format('renglon %s', v_renglon);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.precio_cambios_respeta_promocion() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS precio_cambios_respeta_promocion ON public.precio_cambios;
CREATE TRIGGER precio_cambios_respeta_promocion
  BEFORE INSERT ON public.precio_cambios
  FOR EACH ROW EXECUTE FUNCTION public.precio_cambios_respeta_promocion();

-- Vuelve a poner la foto de antes en lo que se fijó. Idempotente: si ya se
-- restauró, no hace nada.
CREATE OR REPLACE FUNCTION public.promocion_restaurar_precios(p_renglon_id bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_r public.promocion_renglon%ROWTYPE;
  v_fij public.promocion_historial%ROWTYPE;
  v_foto jsonb;
  v_listas jsonb;
  v_conectado boolean := public.erp_conectado('catalogo');
  v_lote uuid := gen_random_uuid();
  v_n integer := 0;
  e jsonb;
  v_orig numeric;
  v_hoy numeric;
BEGIN
  SELECT * INTO v_r FROM public.promocion_renglon WHERE id = p_renglon_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT * INTO v_fij FROM public.promocion_historial
   WHERE renglon_id = p_renglon_id AND evento = 'precios_fijados' ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF EXISTS (SELECT 1 FROM public.promocion_historial
             WHERE renglon_id = p_renglon_id AND evento = 'precios_restaurados' AND id > v_fij.id) THEN
    RETURN 0;
  END IF;
  SELECT valor_antes::jsonb INTO v_foto FROM public.promocion_historial
   WHERE renglon_id = p_renglon_id AND evento = 'precios_antes' AND id < v_fij.id ORDER BY id DESC LIMIT 1;
  IF v_foto IS NULL THEN
    RAISE WARNING 'promocion_restaurar_precios: el renglón % no tiene foto de antes', p_renglon_id;
    RETURN 0;
  END IF;
  v_listas := v_foto->'listas';

  FOR e IN SELECT * FROM jsonb_array_elements(v_fij.valor_despues::jsonb) LOOP
    SELECT (fp->'precios'->>(
              (SELECT (i - 1)::int FROM jsonb_array_elements_text(v_listas) WITH ORDINALITY l(n, i) WHERE l.n = e->>'lista')
            ))::numeric
      INTO v_orig
      FROM jsonb_array_elements(v_foto->'ficha') fp
     WHERE (fp->>'id_pp')::int = (e->>'id_presentacion')::int;
    IF v_orig IS NULL THEN CONTINUE; END IF;
    EXECUTE format('SELECT %I FROM public.product_precios WHERE product_id = $1 AND id_presentacion = $2', e->>'lista')
      INTO v_hoy USING v_r.erp_product_id, (e->>'id_presentacion')::int;
    INSERT INTO public.precio_cambios (product_id, id_presentacion, lista, antes, despues, origen, lote, empleado_id, erp_aplica)
    VALUES (v_r.erp_product_id, (e->>'id_presentacion')::int, e->>'lista', coalesce(v_hoy, 0), round(v_orig, 2),
            'promocion', v_lote, v_fij.actor, v_conectado);
    -- Con el sistema de la caja cortado (la 3.0) el portal es el dueño del precio.
    IF NOT v_conectado THEN
      EXECUTE format('UPDATE public.product_precios SET %I = $1 WHERE product_id = $2 AND id_presentacion = $3', e->>'lista')
        USING round(v_orig, 2), v_r.erp_product_id, (e->>'id_presentacion')::int;
    END IF;
    v_n := v_n + 1;
  END LOOP;

  INSERT INTO public.promocion_historial (promocion_id, renglon_id, evento, valor_antes, valor_despues, actor, nota)
  VALUES (v_r.promocion_id, p_renglon_id, 'precios_restaurados', v_fij.valor_despues, NULL, v_fij.actor,
          format('Terminó la promoción: %s precio(s) vuelven a como estaban.', v_n));
  INSERT INTO public.audit_logs (action, target_id, user_id, user_name, source, severity, details)
  VALUES ('PROMOCION_PRECIOS_RESTAURADOS', p_renglon_id::text, v_fij.actor, NULL, 'SYSTEM', 'INFO',
          jsonb_build_object('promocion_id', v_r.promocion_id, 'renglon_id', p_renglon_id,
                             'product_id', v_r.erp_product_id, 'precios', v_n, 'lote', v_lote));
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.promocion_restaurar_precios(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promocion_restaurar_precios(bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.promocion_renglon_al_cerrar_restaura()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.promocion_restaurar_precios(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.promocion_renglon_al_cerrar_restaura() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS promocion_renglon_al_cerrar_restaura ON public.promocion_renglon;
CREATE TRIGGER promocion_renglon_al_cerrar_restaura
  AFTER UPDATE OF estado ON public.promocion_renglon
  FOR EACH ROW WHEN (OLD.estado = 'abierto' AND NEW.estado = 'cerrado')
  EXECUTE FUNCTION public.promocion_renglon_al_cerrar_restaura();

-- La subida por lote espera a que termine la promoción (si no, el freno de
-- arriba la haría fallar en cada corrida). Definición viva del 2026-12-21,
-- con una sola línea nueva en `pend`.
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

