-- El regalo de puntos se CANJEA en la app con un código (2026-11-30).
--
-- Cambio de decisión del usuario sobre `20261130173504`: los 100 puntos del
-- miércoles 2-dic ya no los asigna la sala a mano. Se reparte UN código para
-- todos; quien lo escribe en la app (Android, o la web en iPhone) recibe un
-- raspable que le descubre los 100 puntos. Así la promoción empuja a descargar
-- la app. Sólo se puede canjear el miércoles de 5:00 p. m. a 10:00 p. m.
-- (hora de El Salvador), una vez por persona, y vence a los 7 días contados
-- desde el día siguiente (usable hasta el 9-dic inclusive).
--
--  · `puntos_promocion` gana `codigo` (único, en mayúsculas) y la ventana
--    exacta `inicia_at`/`termina_at`. `desde`/`hasta` siguen siendo los días.
--  · Se quita el regalo a mano: `puntos_regalar_promocion` y
--    `puntos_promociones_de` (el usuario: «quítalo»).
--  · `puntos_canjear_codigo`: lo llama SÓLO el servidor de la app
--    (`app-clientes`, service_role) con el cliente de la sesión. Con un código
--    compartido no hay qué adivinar, así que el freno es la ventana y el «una
--    vez por persona» (cuenta, o cualquier ficha con su DUI).
--  · `puntos_promocion_canjes`: cuántos se canjearon, cuántos puntos se usaron
--    y cuántos vencieron — el control que pidió el usuario.
SET lock_timeout = '5s';

ALTER TABLE public.puntos_promocion
  ADD COLUMN IF NOT EXISTS codigo text,
  ADD COLUMN IF NOT EXISTS inicia_at timestamptz,
  ADD COLUMN IF NOT EXISTS termina_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS puntos_promocion_codigo_unico
  ON public.puntos_promocion (upper(codigo)) WHERE codigo IS NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'puntos_promocion_ventana') THEN
    ALTER TABLE public.puntos_promocion ADD CONSTRAINT puntos_promocion_ventana
      CHECK (codigo IS NULL OR (inicia_at IS NOT NULL AND termina_at > inicia_at));
  END IF;
END $$;

UPDATE public.puntos_promocion
   SET codigo = 'POPULAR26',
       nombre = 'Cupón de regalo',
       inicia_at = TIMESTAMPTZ '2026-12-02 17:00:00-06',
       termina_at = TIMESTAMPTZ '2026-12-02 22:00:00-06'
 WHERE clave = 'regalo-2026-12-02';

DROP FUNCTION IF EXISTS public.puntos_regalar_promocion(bigint, text, text);
DROP FUNCTION IF EXISTS public.puntos_promociones_de(bigint);

-- «miércoles 2 de diciembre» y «5:00 p. m.», para los mensajes al cliente.
CREATE OR REPLACE FUNCTION public.puntos_fecha_y_hora_sv(p timestamptz, p_parte text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE p_parte
    WHEN 'dia' THEN
      (ARRAY['domingo','lunes','martes','miércoles','jueves','viernes','sábado'])[extract(dow FROM l)::int + 1]
      || ' ' || extract(day FROM l)::int || ' de '
      || (ARRAY['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'])[extract(month FROM l)::int]
    ELSE
      ((extract(hour FROM l)::int + 11) % 12 + 1) || ':' || to_char(l, 'MI')
      || CASE WHEN extract(hour FROM l) < 12 THEN ' a. m.' ELSE ' p. m.' END
  END
  FROM (SELECT p AT TIME ZONE 'America/El_Salvador' AS l) x;
$function$;
REVOKE EXECUTE ON FUNCTION public.puntos_fecha_y_hora_sv(timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_fecha_y_hora_sv(timestamptz, text) TO authenticated, service_role;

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

  IF EXISTS (SELECT 1 FROM public.puntos_lote l JOIN public.customers c ON c.id = l.customer_id
              WHERE l.promocion = v_promo.clave
                AND (l.customer_id = v_tit
                     OR (v_dui IS NOT NULL AND regexp_replace(coalesce(c.dui, ''), '\D', '', 'g') = v_dui))) THEN
    RETURN json_build_object('ok', false, 'mensaje', 'Ya usaste este cupón.');
  END IF;

  -- Los días cuentan desde mañana: canjeado el 2, se usa hasta el 9 inclusive.
  v_vence := v_hoy + v_promo.dias_vigencia;
  INSERT INTO public.puntos_lote (customer_id, origen, puntos, restantes, ganado_el, vence_el, motivo, promocion)
  VALUES (v_tit, 'ajuste', v_promo.puntos, v_promo.puntos, v_hoy, v_vence,
          v_promo.nombre || ' · ' || upper(v_promo.codigo), v_promo.clave)
  RETURNING id INTO v_lote;
  UPDATE public.puntos_cuenta
     SET saldo = saldo + v_promo.puntos, ganados = ganados + v_promo.puntos, updated_at = now()
   WHERE customer_id = v_tit
  RETURNING saldo INTO v_saldo;

  RETURN json_build_object('ok', true, 'id', v_lote, 'puntos', v_promo.puntos, 'vence_el', v_vence,
                           'saldo', v_saldo, 'titulo', v_promo.nombre);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.puntos_canjear_codigo(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.puntos_canjear_codigo(bigint, text) TO service_role;

-- El control: por promoción, cuántos canjes, cuántos puntos se usaron y cuántos vencieron.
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
           'canjeados', coalesce(x.n, 0), 'puntos_dados', coalesce(x.dados, 0),
           'puntos_usados', coalesce(x.usados, 0), 'puntos_vencidos', coalesce(x.vencidos, 0),
           'puntos_vigentes', coalesce(x.vigentes, 0), 'ultimo_at', x.ultimo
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
   WHERE (SELECT public.auth_has_module_permission('puntos', 'can_view'));
$function$;
REVOKE EXECUTE ON FUNCTION public.puntos_promocion_canjes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_promocion_canjes() TO authenticated, service_role;
