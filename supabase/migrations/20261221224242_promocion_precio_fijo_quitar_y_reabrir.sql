-- Precio fijo de promoción: quitar un renglón y reabrirlo (Revisión H3 y H2,
-- 2026-12-21).
--
-- H3. `quitar_renglon` BORRA el renglón y el trigger de restaurar sólo miraba
--     el UPDATE a cerrado: la caja se quedaba con el precio de la promoción
--     para siempre. Ahora un BEFORE DELETE restaura (la función ya es
--     idempotente: si ya se restauró, no hace nada).
-- H2. Reactivar la promoción o extender un renglón cerrado lo reabre, pero el
--     precio no se volvía a fijar. Ahora, al pasar de cerrado a abierto:
--       · lo de la restauración que todavía no salió a la caja se cancela (la
--         caja sigue con el precio de la promoción);
--       · si hay otro cambio de precio del producto esperando salir, no se
--         reabre: ese cambio pisaría el precio fijo;
--       · foto nueva = la foto vieja más todo cambio aplicado después (nunca
--         la copia del portal, que puede ir atrasada respecto de la caja);
--         conserva los % automáticos de la foto;
--       · se vuelven a encolar los precios fijados, con su evento. Lo que
--         valía la viñeta toma la viñeta de la foto nueva.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.promocion_renglon_al_quitar_restaura()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.promocion_restaurar_precios(OLD.id);
  RETURN OLD;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.promocion_renglon_al_quitar_restaura() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS promocion_renglon_al_quitar_restaura ON public.promocion_renglon;
CREATE TRIGGER promocion_renglon_al_quitar_restaura
  BEFORE DELETE ON public.promocion_renglon
  FOR EACH ROW EXECUTE FUNCTION public.promocion_renglon_al_quitar_restaura();

CREATE OR REPLACE FUNCTION public.promocion_volver_a_fijar(p_renglon_id bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_r public.promocion_renglon%ROWTYPE;
  v_fij public.promocion_historial%ROWTYPE;
  v_res public.promocion_historial%ROWTYPE;
  v_foto_vieja jsonb;
  v_listas jsonb;
  v_ficha jsonb := '[]'::jsonb;
  v_fijados jsonb := '[]'::jsonb;
  v_conectado boolean := public.erp_conectado('catalogo');
  v_lote uuid := gen_random_uuid();
  v_actor uuid := public.auth_employee_id();
  v_cancelados integer := 0;
  v_n integer := 0;
  fp jsonb;
  e jsonb;
  v_precios jsonb;
  v_i integer;
  v_lista text;
  v_val numeric;
  v_vin_vieja numeric;
  v_vin_nueva numeric;
  v_desp numeric;
  v_hoy numeric;
BEGIN
  SELECT * INTO v_r FROM public.promocion_renglon WHERE id = p_renglon_id;
  IF NOT FOUND OR v_r.estado <> 'abierto' THEN RETURN 0; END IF;
  SELECT * INTO v_fij FROM public.promocion_historial
   WHERE renglon_id = p_renglon_id AND evento = 'precios_fijados' ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN 0; END IF;                       -- no es de precio fijo
  SELECT * INTO v_res FROM public.promocion_historial
   WHERE renglon_id = p_renglon_id AND evento = 'precios_restaurados' AND id > v_fij.id ORDER BY id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN 0; END IF;                       -- sigue fijo
  SELECT valor_antes::jsonb INTO v_foto_vieja FROM public.promocion_historial
   WHERE renglon_id = p_renglon_id AND evento = 'precios_antes' AND id < v_fij.id ORDER BY id DESC LIMIT 1;
  IF v_foto_vieja IS NULL THEN
    RAISE EXCEPTION 'SIN_FOTO: el producto no tiene la foto de sus precios de antes; avisa a Soporte';
  END IF;
  v_listas := v_foto_vieja->'listas';

  UPDATE public.precio_cambios
     SET erp_aplica = false, erp_error = 'No se envió: la promoción se reabrió antes.'
   WHERE product_id = v_r.erp_product_id AND origen = 'promocion'
     AND erp_aplica AND erp_enviado_at IS NULL AND created_at >= v_res.created_at;
  GET DIAGNOSTICS v_cancelados = ROW_COUNT;

  IF EXISTS (SELECT 1 FROM public.precio_cambios
              WHERE product_id = v_r.erp_product_id AND origen <> 'promocion'
                AND erp_aplica AND erp_enviado_at IS NULL) THEN
    RAISE EXCEPTION 'PRECIO_EN_CAMINO: este producto tiene un cambio de precio esperando llegar a la caja. Vuelve a intentarlo en unos minutos';
  END IF;

  FOR fp IN SELECT * FROM jsonb_array_elements(v_foto_vieja->'ficha') LOOP
    v_precios := '[]'::jsonb;
    FOR v_i IN 0 .. jsonb_array_length(v_listas) - 1 LOOP
      v_lista := v_listas->>v_i;
      SELECT c.despues INTO v_val FROM public.precio_cambios c
       WHERE c.product_id = v_r.erp_product_id AND c.id_presentacion = (fp->>'id_pp')::int AND c.lista = v_lista
         AND c.created_at > v_fij.created_at AND c.origen <> 'promocion'
         AND (c.erp_enviado_at IS NOT NULL OR NOT c.erp_aplica AND c.erp_error IS NULL)
       ORDER BY c.id DESC LIMIT 1;
      IF NOT FOUND THEN v_val := (fp->'precios'->>v_i)::numeric; END IF;
      v_precios := v_precios || to_jsonb(to_char(v_val, 'FM999990.0000'));
    END LOOP;
    v_ficha := v_ficha || jsonb_set(fp, '{precios}', v_precios);
  END LOOP;

  INSERT INTO public.promocion_historial (promocion_id, renglon_id, evento, valor_antes, valor_despues, actor, nota)
  VALUES (v_r.promocion_id, p_renglon_id, 'precios_antes',
          jsonb_set(v_foto_vieja, '{ficha}', v_ficha)::text, NULL, coalesce(v_actor, v_fij.actor),
          format('Foto al reabrir la promoción: la anterior más los cambios aplicados después (%s envío(s) de la restauración cancelados).', v_cancelados));

  FOR e IN SELECT * FROM jsonb_array_elements(v_fij.valor_despues::jsonb) LOOP
    SELECT (f->'precios'->>0)::numeric INTO v_vin_vieja FROM jsonb_array_elements(v_foto_vieja->'ficha') f
     WHERE (f->>'id_pp')::int = (e->>'id_presentacion')::int;
    SELECT (f->'precios'->>0)::numeric INTO v_vin_nueva FROM jsonb_array_elements(v_ficha) f
     WHERE (f->>'id_pp')::int = (e->>'id_presentacion')::int;
    v_desp := (e->>'despues')::numeric;
    IF v_vin_vieja IS NOT NULL AND v_desp = v_vin_vieja AND v_vin_nueva IS NOT NULL THEN v_desp := v_vin_nueva; END IF;
    v_fijados := v_fijados || jsonb_build_object('id_presentacion', (e->>'id_presentacion')::int, 'lista', e->>'lista', 'despues', v_desp);
  END LOOP;

  INSERT INTO public.promocion_historial (promocion_id, renglon_id, evento, valor_antes, valor_despues, actor, nota)
  VALUES (v_r.promocion_id, p_renglon_id, 'precios_fijados', NULL, v_fijados::text, coalesce(v_actor, v_fij.actor),
          'Se reabrió la promoción: el precio vuelve a quedar fijo en la caja.');

  FOR e IN SELECT * FROM jsonb_array_elements(v_fijados) LOOP
    EXECUTE format('SELECT %I FROM public.product_precios WHERE product_id = $1 AND id_presentacion = $2', e->>'lista')
      INTO v_hoy USING v_r.erp_product_id, (e->>'id_presentacion')::int;
    INSERT INTO public.precio_cambios (product_id, id_presentacion, lista, antes, despues, origen, lote, empleado_id, erp_aplica)
    VALUES (v_r.erp_product_id, (e->>'id_presentacion')::int, e->>'lista', coalesce(v_hoy, 0), round((e->>'despues')::numeric, 2),
            'promocion', v_lote, coalesce(v_actor, v_fij.actor), v_conectado);
    IF NOT v_conectado THEN
      EXECUTE format('UPDATE public.product_precios SET %I = $1 WHERE product_id = $2 AND id_presentacion = $3', e->>'lista')
        USING round((e->>'despues')::numeric, 2), v_r.erp_product_id, (e->>'id_presentacion')::int;
    END IF;
    v_n := v_n + 1;
  END LOOP;

  INSERT INTO public.audit_logs (action, target_id, user_id, user_name, source, severity, details)
  VALUES ('PROMOCION_PRECIOS_FIJADOS', p_renglon_id::text, coalesce(v_actor, v_fij.actor), NULL, 'SYSTEM', 'INFO',
          jsonb_build_object('promocion_id', v_r.promocion_id, 'renglon_id', p_renglon_id, 'product_id', v_r.erp_product_id,
                             'precios', v_n, 'lote', v_lote, 'reabierto', true, 'restauracion_cancelada', v_cancelados));
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.promocion_volver_a_fijar(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promocion_volver_a_fijar(bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.promocion_renglon_al_reabrir_fija()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.promocion_volver_a_fijar(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.promocion_renglon_al_reabrir_fija() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS promocion_renglon_al_reabrir_fija ON public.promocion_renglon;
CREATE TRIGGER promocion_renglon_al_reabrir_fija
  AFTER UPDATE OF estado ON public.promocion_renglon
  FOR EACH ROW WHEN (OLD.estado = 'cerrado' AND NEW.estado = 'abierto')
  EXECUTE FUNCTION public.promocion_renglon_al_reabrir_fija();
