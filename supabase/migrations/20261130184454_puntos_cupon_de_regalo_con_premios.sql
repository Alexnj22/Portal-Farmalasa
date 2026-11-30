-- El cupón de regalo reparte PREMIOS, no sólo puntos (2026-11-30).
--
-- Decisión del usuario para el miércoles 2-dic (POPULAR26): entre quienes
-- canjean el código se sortean 10 blísteres de acetaminofén (MK 500 mg),
-- 5 paletas de La Nevería y 2 Neurobion 25,000; los demás reciben 100 puntos.
-- «Por suerte, sin cuidar la hora»: cada canje tiene la misma probabilidad de
-- sacar un premio mientras quede cupo; si entra mucha gente temprano, se
-- acaban temprano. El usuario espera 50-100 personas: blíster 12 %, paleta 6 %,
-- Neurobion 2.5 % por canje (con ~80 canjes salen casi todos); el resto, puntos.
--
--  · `puntos_promocion.premios`: la lista del sorteo. Cada premio lleva su
--    `cupo` (cuántos hay en total) y su `peso` (probabilidad en %, por canje).
--    Lo que no sale premio son los `puntos` de la promoción.
--  · `puntos_promocion.una_vez`: una vez por persona (siempre, salvo una
--    promoción de prueba).
--  · El premio de producto vive donde ya viven los del raspable del mes
--    (`puntos_premios`), así la sala lo entrega con el mismo flujo
--    (`entregar-premio`). Lleva `promocion` y no `mes`.
--  · La paleta «se entrega según disponibilidad» (usuario): el premio guarda
--    las paletas de La Nevería posibles en `alternativas`, y al entregarlo se
--    descarga la que más haya en esa sucursal.
SET lock_timeout = '5s';

ALTER TABLE public.puntos_promocion
  ADD COLUMN IF NOT EXISTS premios jsonb,
  ADD COLUMN IF NOT EXISTS una_vez boolean NOT NULL DEFAULT true;

ALTER TABLE public.puntos_premios
  ADD COLUMN IF NOT EXISTS promocion text REFERENCES public.puntos_promocion(clave),
  ADD COLUMN IF NOT EXISTS alternativas bigint[];
ALTER TABLE public.puntos_premios ALTER COLUMN mes DROP NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'puntos_premios_mes_o_promocion') THEN
    ALTER TABLE public.puntos_premios ADD CONSTRAINT puntos_premios_mes_o_promocion
      CHECK (mes IS NOT NULL OR promocion IS NOT NULL);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS puntos_premios_promocion ON public.puntos_premios (promocion) WHERE promocion IS NOT NULL;

-- «Una vez por persona» lo decide la función (con la cuenta tomada), porque
-- una promoción de prueba se puede canjear varias veces.
DROP INDEX IF EXISTS public.puntos_lote_promocion_una_vez;

UPDATE public.puntos_promocion
   SET premios = jsonb_build_array(
         jsonb_build_object('tipo', 'producto', 'nombre', 'Blíster de Acetaminofén 500 mg', 'product_id', 2215,
                            'presentacion_tipo', 'BLISTER', 'factor', 10, 'cantidad', 1, 'cupo', 10, 'peso', 12),
         jsonb_build_object('tipo', 'producto', 'nombre', 'Paleta de La Nevería', 'laboratorio_id', 249, 'prefijo', 'PALETA',
                            'presentacion_tipo', 'UNIDAD', 'factor', 1, 'cantidad', 1, 'cupo', 5, 'peso', 6),
         jsonb_build_object('tipo', 'producto', 'nombre', 'Neurobion 25,000 ampolla', 'product_id', 2165,
                            'presentacion_tipo', 'CAJA', 'factor', 1, 'cantidad', 1, 'cupo', 2, 'peso', 2.5))
 WHERE clave = 'regalo-2026-12-02';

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
REVOKE EXECUTE ON FUNCTION public.puntos_canjear_codigo(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.puntos_canjear_codigo(bigint, text) TO service_role;

-- El control, ahora con los premios: cuántos salieron y cuántos se entregaron.
CREATE OR REPLACE FUNCTION public.puntos_promocion_canjes()
 RETURNS json
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT coalesce(json_agg(json_build_object(
           'clave', p.clave, 'nombre', p.nombre, 'codigo', p.codigo, 'puntos', p.puntos,
           'inicia_at', p.inicia_at, 'termina_at', p.termina_at, 'dias_vigencia', p.dias_vigencia,
           'canjeados', coalesce(x.n, 0) + coalesce(pr.n, 0), 'con_puntos', coalesce(x.n, 0),
           'puntos_dados', coalesce(x.dados, 0),
           'puntos_usados', coalesce(x.usados, 0), 'puntos_vencidos', coalesce(x.vencidos, 0),
           'puntos_vigentes', coalesce(x.vigentes, 0), 'ultimo_at', greatest(x.ultimo, pr.ultimo),
           'premios', coalesce((
             SELECT json_agg(json_build_object(
                      'nombre', e->>'nombre', 'cupo', (e->>'cupo')::integer,
                      'salieron', (SELECT count(*) FROM public.puntos_premios pp
                                    WHERE pp.promocion = p.clave AND pp.nombre = e->>'nombre'),
                      'entregados', (SELECT count(*) FROM public.puntos_premios pp
                                      WHERE pp.promocion = p.clave AND pp.nombre = e->>'nombre' AND pp.estado = 'ENTREGADO'))
                    ORDER BY o)
               FROM jsonb_array_elements(p.premios) WITH ORDINALITY AS t(e, o)), '[]'::json)
         ) ORDER BY p.inicia_at DESC NULLS LAST, p.clave), '[]'::json)
    FROM public.puntos_promocion p
    LEFT JOIN LATERAL (
      SELECT count(*) AS n, sum(l.puntos) AS dados,
             sum(l.puntos - l.restantes) - coalesce(sum(v.p), 0) AS usados,
             coalesce(sum(v.p), 0) AS vencidos,
             sum(l.restantes) AS vigentes,
             max(l.created_at) AS ultimo
        FROM public.puntos_lote l
        LEFT JOIN LATERAL (
          SELECT sum(sl.puntos) AS p FROM public.puntos_salida_lote sl
            JOIN public.puntos_salida s ON s.id = sl.salida_id AND s.tipo = 'vencimiento'
           WHERE sl.lote_id = l.id) v ON true
       WHERE l.promocion = p.clave) x ON true
    LEFT JOIN LATERAL (
      SELECT count(*) AS n, max(pp.created_at) AS ultimo FROM public.puntos_premios pp WHERE pp.promocion = p.clave) pr ON true
   WHERE (SELECT public.auth_has_module_permission('puntos', 'can_view'));
$function$;
REVOKE EXECUTE ON FUNCTION public.puntos_promocion_canjes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_promocion_canjes() TO authenticated, service_role;

-- Tomar el premio en la sala devuelve también las `alternativas` (la paleta).
CREATE OR REPLACE FUNCTION public.puntos_premio_tomar(p_id bigint, p_branch integer)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v public.puntos_premios%ROWTYPE;
BEGIN
  SELECT * INTO v FROM public.puntos_premios WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ese premio no existe.'; END IF;
  IF v.estado = 'ENTREGADO' THEN RAISE EXCEPTION 'Ese premio ya se entregó.'; END IF;
  IF v.vence_el < v_hoy THEN RAISE EXCEPTION 'Ese premio venció el %.', to_char(v.vence_el, 'DD/MM/YYYY'); END IF;
  IF v.estado = 'ENTREGANDO' AND v.tomado_at >= now() - interval '3 minutes' THEN
    RAISE EXCEPTION 'Ese premio se está entregando en este momento.';
  END IF;
  IF v.tipo = 'promocional' AND v.reserva_branch IS NOT NULL AND v.reserva_branch <> p_branch THEN
    RAISE EXCEPTION 'Ese regalo está apartado en otra sucursal: se retira allá.';
  END IF;
  IF v.tipo = 'promocional' AND public.promocional_libres(v.promocional_id, p_branch, v.id) < v.cantidad THEN
    RAISE EXCEPTION 'En esta sucursal no hay de ese regalo.';
  END IF;
  PERFORM public.puntos_premio_exigir_cupo_sala(p_id, p_branch);
  UPDATE public.puntos_premios SET estado = 'ENTREGANDO', tomado_at = now(), branch_id = p_branch WHERE id = p_id
  RETURNING * INTO v;
  RETURN (SELECT json_build_object('id', v.id, 'codigo', v.codigo, 'tipo', v.tipo, 'nombre', v.nombre,
            'product_id', v.product_id, 'presentacion_tipo', v.presentacion_tipo, 'factor', v.factor,
            'cantidad', v.cantidad, 'promocional_id', v.promocional_id, 'branch_id', v.branch_id,
            'alternativas', v.alternativas,
            'cliente', c.name, 'customer_id', c.id)
            FROM public.customers c WHERE c.id = v.customer_id);
END $function$;
