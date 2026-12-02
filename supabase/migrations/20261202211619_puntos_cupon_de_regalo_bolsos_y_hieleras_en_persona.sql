-- Rifa del cupón de regalo de hoy (2026-12-02): 13 bolsos Griin Skin y 3
-- hieleras. Pedido del usuario: se entregan EN PERSONA, fuera del flujo de
-- sucursal (no se descuentan de ninguna existencia). Probabilidad elegida por
-- el usuario: la misma proporción de los otros premios (≈1.2 × cupo).
SET lock_timeout = '5s';

ALTER TABLE public.puntos_premios ADD COLUMN IF NOT EXISTS en_persona boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.puntos_premios.en_persona IS
  'Se entrega en persona, fuera del flujo de sucursal: la app no ofrece sucursales ni apartar.';

INSERT INTO public.promocionales (nombre, descripcion)
SELECT x.nombre, x.descripcion FROM (VALUES
  ('Bolso Griin Skin', 'Rifa del cupón de regalo, 2026-12-02'),
  ('Hielera', 'Rifa del cupón de regalo, 2026-12-02')) x(nombre, descripcion)
WHERE NOT EXISTS (SELECT 1 FROM public.promocionales p WHERE p.nombre = x.nombre);

UPDATE public.puntos_promocion p
   SET premios = (SELECT jsonb_agg(e) FROM jsonb_array_elements(p.premios) e
                   WHERE e->>'nombre' NOT IN ('Bolso Griin Skin', 'Hielera'))
              || jsonb_build_array(
                   jsonb_build_object('tipo', 'promocional', 'nombre', 'Bolso Griin Skin', 'cantidad', 1, 'en_persona', true,
                                      'promocional_id', (SELECT id FROM public.promocionales WHERE nombre = 'Bolso Griin Skin'),
                                      'cupo', 13, 'peso', 15.5),
                   jsonb_build_object('tipo', 'promocional', 'nombre', 'Hielera', 'cantidad', 1, 'en_persona', true,
                                      'promocional_id', (SELECT id FROM public.promocionales WHERE nombre = 'Hielera'),
                                      'cupo', 3, 'peso', 3.5))
 WHERE p.clave = 'regalo-2026-12-02';

CREATE OR REPLACE FUNCTION public.puntos_canjear_codigo(p_customer_id bigint, p_codigo text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_codigo text := upper(regexp_replace(coalesce(p_codigo, ''), '\s', '', 'g'));
  v_hoy    date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_promo  public.puntos_promocion;
  v_tit    bigint;
  v_cli    record;
  v_dui    text;
  v_vence  date;
  v_lote   bigint;
  v_saldo  integer;
  e        jsonb;
  v_elegido jsonb;
  v_tiro   numeric;
  v_acum   numeric := 0;
  v_alt    bigint[];
  v_prod   bigint;
  v_premio record;
BEGIN
  IF v_codigo = '' THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Escribe el código del cupón.');
  END IF;
  SELECT * INTO v_promo FROM public.puntos_promocion WHERE upper(codigo) = v_codigo;
  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Ese código no existe. Revisa que esté bien escrito.');
  END IF;
  IF now() < v_promo.inicia_at THEN
    RETURN json_build_object('ok', false, 'mensaje', format('Este cupón se puede usar el %s, de %s a %s',
      public.puntos_fecha_y_hora_sv(v_promo.inicia_at, 'dia'), public.puntos_fecha_y_hora_sv(v_promo.inicia_at, 'hora'),
      public.puntos_fecha_y_hora_sv(v_promo.termina_at, 'hora')));
  END IF;
  IF now() >= v_promo.termina_at THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Este cupón ya terminó.');
  END IF;
  IF public.puntos_fuente() <> 'portal' THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Ahora no se puede usar. Inténtalo en unos minutos.');
  END IF;

  v_tit := public.puntos_titular(p_customer_id);
  SELECT c.id, c.dui, c.acumula_puntos, c.acepta_programa_puntos, c.tipo_persona
    INTO v_cli FROM public.customers c WHERE c.id = v_tit;
  IF NOT FOUND OR public.cliente_es_generico(v_tit) THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Tu cuenta todavía no está lista. Pregunta en la farmacia.');
  END IF;
  IF v_cli.tipo_persona IS NOT DISTINCT FROM 'juridica' THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Este cupón es sólo para personas.');
  END IF;
  IF v_cli.acumula_puntos IS NOT DISTINCT FROM false THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Tu cuenta no acumula puntos. Pregunta en la farmacia.');
  END IF;
  IF v_cli.acepta_programa_puntos IS NOT DISTINCT FROM false THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Saliste del programa de puntos. Vuelve a unirte para usar el cupón.');
  END IF;

  v_dui := regexp_replace(coalesce(v_cli.dui, ''), '\D', '', 'g');
  IF length(v_dui) <> 9 THEN v_dui := NULL; END IF;

  INSERT INTO public.puntos_cuenta (customer_id) VALUES (v_tit) ON CONFLICT (customer_id) DO NOTHING;
  -- Fila tomada: dos toques seguidos al botón se ponen en fila.
  SELECT saldo INTO v_saldo FROM public.puntos_cuenta WHERE customer_id = v_tit FOR UPDATE;

  IF v_promo.una_vez AND (
       EXISTS (SELECT 1 FROM public.puntos_lote l JOIN public.customers c ON c.id = l.customer_id
                WHERE l.promocion = v_promo.clave
                  AND (l.customer_id = v_tit
                       OR (v_dui IS NOT NULL AND regexp_replace(coalesce(c.dui, ''), '\D', '', 'g') = v_dui)))
    OR EXISTS (SELECT 1 FROM public.puntos_premios pp JOIN public.customers c ON c.id = pp.customer_id
                WHERE pp.promocion = v_promo.clave
                  AND (pp.customer_id = v_tit
                       OR (v_dui IS NOT NULL AND regexp_replace(coalesce(c.dui, ''), '\D', '', 'g') = v_dui)))) THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Ya usaste este cupón.');
  END IF;

  -- Los días cuentan desde mañana: canjeado el 2, se usa hasta el 9 inclusive.
  v_vence := v_hoy + v_promo.dias_vigencia;

  -- El sorteo. La promoción se toma para que el cupo de cada premio se cuente
  -- en fila: dos canjes a la vez no se llevan el último blíster los dos.
  IF v_promo.premios IS NOT NULL AND jsonb_array_length(v_promo.premios) > 0 THEN
    PERFORM 1 FROM public.puntos_promocion WHERE clave = v_promo.clave FOR UPDATE;
    v_tiro := random() * 100;
    FOR e IN SELECT x FROM jsonb_array_elements(v_promo.premios) x LOOP
      CONTINUE WHEN (SELECT count(*) FROM public.puntos_premios pp
                      WHERE pp.promocion = v_promo.clave AND pp.nombre = e->>'nombre') >= (e->>'cupo')::integer;
      v_acum := v_acum + (e->>'peso')::numeric;
      IF v_tiro < v_acum THEN v_elegido := e; EXIT; END IF;
    END LOOP;
  END IF;

  -- Un regalo promocional (bolso, hielera — 2026-12-02): no es producto ni
  -- sale de existencias de sucursal; se entrega en persona.
  IF v_elegido IS NOT NULL AND v_elegido->>'tipo' = 'promocional' THEN
    INSERT INTO public.puntos_premios (customer_id, tipo, nombre, promocional_id, cantidad,
                                       nivel, mes, ganado_el, vence_el, costo, promocion, en_persona)
    VALUES (v_tit, 'promocional', v_elegido->>'nombre', (v_elegido->>'promocional_id')::bigint,
            coalesce((v_elegido->>'cantidad')::integer, 1), v_promo.nombre, NULL, v_hoy, v_vence,
            (SELECT pr.costo FROM public.promocionales pr WHERE pr.id = (v_elegido->>'promocional_id')::bigint),
            v_promo.clave, coalesce((v_elegido->>'en_persona')::boolean, false))
    RETURNING id, codigo INTO v_premio;
    RETURN json_build_object('ok', true, 'clase', 'premio', 'id', v_premio.id, 'codigo', v_premio.codigo,
                             'premio', v_elegido->>'nombre', 'vence_el', v_vence, 'titulo', v_promo.nombre);
  END IF;

  IF v_elegido IS NOT NULL THEN
    -- Un premio «según disponibilidad» (la paleta): todas las de esa marca con
    -- esa presentación; al entregar se descarga la que haya en la sucursal.
    IF v_elegido ? 'laboratorio_id' THEN
      SELECT array_agg(p.id ORDER BY coalesce(i.n, 0) DESC, p.id), (array_agg(p.id ORDER BY coalesce(i.n, 0) DESC, p.id))[1]
        INTO v_alt, v_prod
        FROM public.products p
        LEFT JOIN (SELECT erp_product_id, sum(cantidad) AS n FROM public.inventory
                    WHERE NOT coalesce(is_vencidos, false) AND cantidad > 0 GROUP BY 1) i ON i.erp_product_id = p.id
       WHERE p.activo AND p.laboratorio_id = (v_elegido->>'laboratorio_id')::bigint
         AND p.nombre ILIKE (v_elegido->>'prefijo') || '%';
    ELSE
      v_prod := (v_elegido->>'product_id')::bigint;
    END IF;
  END IF;

  IF v_prod IS NOT NULL THEN
    INSERT INTO public.puntos_premios (customer_id, tipo, nombre, product_id, presentacion_tipo, factor, cantidad,
                                       nivel, mes, ganado_el, vence_el, costo, promocion, alternativas)
    VALUES (v_tit, 'producto', v_elegido->>'nombre', v_prod, v_elegido->>'presentacion_tipo',
            (v_elegido->>'factor')::integer, coalesce((v_elegido->>'cantidad')::integer, 1),
            v_promo.nombre, NULL, v_hoy, v_vence,
            (SELECT max(pr.costo) * coalesce((v_elegido->>'cantidad')::integer, 1) FROM public.product_precios pr
              WHERE pr.product_id = v_prod AND pr.factor = (v_elegido->>'factor')::integer AND pr.activo),
            v_promo.clave, v_alt)
    RETURNING id, codigo INTO v_premio;
    RETURN json_build_object('ok', true, 'clase', 'premio', 'id', v_premio.id, 'codigo', v_premio.codigo,
                             'premio', v_elegido->>'nombre', 'vence_el', v_vence, 'titulo', v_promo.nombre);
  END IF;

  INSERT INTO public.puntos_lote (customer_id, origen, puntos, restantes, ganado_el, vence_el, motivo, promocion)
  VALUES (v_tit, 'ajuste', v_promo.puntos, v_promo.puntos, v_hoy, v_vence,
          v_promo.nombre || ' · ' || upper(v_promo.codigo), v_promo.clave)
  RETURNING id INTO v_lote;
  UPDATE public.puntos_cuenta
     SET saldo = saldo + v_promo.puntos, ganados = ganados + v_promo.puntos, updated_at = now()
   WHERE customer_id = v_tit
  RETURNING saldo INTO v_saldo;

  RETURN json_build_object('ok', true, 'clase', 'regalo', 'id', v_lote, 'puntos', v_promo.puntos, 'vence_el', v_vence,
                           'saldo', v_saldo, 'titulo', v_promo.nombre);
END;
$function$;
