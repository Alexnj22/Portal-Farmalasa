-- Puntos de regalo por promoción, con su propio vencimiento (2026-11-30).
--
-- Primera: el miércoles 2-dic-2026 se regalan 100 puntos por persona, asignados
-- a mano desde la cuenta del cliente, y vencen a los 7 días contados desde el
-- día siguiente (se pueden usar hasta el miércoles 9-dic inclusive; el cron
-- `puntos-vencer-diario` los quita el 10-dic). Decisión del usuario.
--
-- Cuatro piezas:
--  1. `puntos_promocion`: qué se regala, cuántos, cuántos días dura y entre qué
--     fechas se puede asignar. La próxima promoción es una fila, no código.
--  2. `puntos_lote.promocion`: marca el grupo con su promoción. El índice único
--     (customer_id, promocion) es lo que garantiza UNA vez por cuenta aunque
--     dos personas lo asignen a la vez. El grupo sigue siendo `origen='ajuste'`
--     a propósito: todo lo que ya muestra un ajuste (quién lo dio, estado de
--     cuenta, app del cliente, «Puntos de regalo» en /mis-puntos) lo muestra
--     sin tocar nada.
--  3. `puntos_regalar_promocion`: la única forma de asignarlo, con sus frenos.
--  4. El canje gasta primero lo que VENCE antes, no lo más viejo. Sin esto,
--     quien tenía puntos de compras y canjeaba durante la semana gastaba los
--     viejos y el regalo se le vencía igual. Para los grupos de 12 meses el
--     orden no cambia (vencen en el mismo orden en que se ganaron).
--
-- Y el vigilante deja de anotar cada regalo como «puntos dados a mano»: serían
-- cientos de avisos en un día. El freno contra regalarse a uno mismo vive en
-- la función.
SET lock_timeout = '5s';

-- 1 · Las promociones
CREATE TABLE IF NOT EXISTS public.puntos_promocion (
  clave          text PRIMARY KEY,
  nombre         text NOT NULL,
  puntos         integer NOT NULL CHECK (puntos > 0 AND puntos <= 10000),
  dias_vigencia  integer NOT NULL CHECK (dias_vigencia BETWEEN 1 AND 366),
  desde          date NOT NULL,
  hasta          date NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (hasta >= desde)
);
ALTER TABLE public.puntos_promocion ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS puntos_promocion_select ON public.puntos_promocion;
CREATE POLICY puntos_promocion_select ON public.puntos_promocion
  FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.puntos_promocion FROM anon;

INSERT INTO public.puntos_promocion (clave, nombre, puntos, dias_vigencia, desde, hasta)
VALUES ('regalo-2026-12-02', 'Regalo de 100 puntos', 100, 7, DATE '2026-12-02', DATE '2026-12-02')
ON CONFLICT (clave) DO NOTHING;

-- 2 · La marca en el grupo
ALTER TABLE public.puntos_lote
  ADD COLUMN IF NOT EXISTS promocion text REFERENCES public.puntos_promocion(clave);
CREATE UNIQUE INDEX IF NOT EXISTS puntos_lote_promocion_una_vez
  ON public.puntos_lote (customer_id, promocion) WHERE promocion IS NOT NULL;
CREATE INDEX IF NOT EXISTS puntos_lote_promocion_fk
  ON public.puntos_lote (promocion) WHERE promocion IS NOT NULL;

-- 3 · Asignar el regalo
CREATE OR REPLACE FUNCTION public.puntos_regalar_promocion(p_customer_id bigint, p_clave text, p_nota text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_quien  uuid := public.auth_employee_id();
  v_hoy    date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_promo  public.puntos_promocion;
  v_tit    bigint;
  v_cli    record;
  v_dui    text;
  v_dui_yo text;
  v_ya     record;
  v_vence  date;
  v_saldo  integer;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('puntos_ajustar', 'can_view')) THEN
    RAISE EXCEPTION 'No tienes permiso para regalar puntos.' USING ERRCODE = '42501';
  END IF;
  IF public.puntos_fuente() <> 'portal' THEN
    RAISE EXCEPTION 'El programa de puntos todavía no funciona en el portal.';
  END IF;

  SELECT * INTO v_promo FROM public.puntos_promocion WHERE clave = p_clave;
  IF NOT FOUND THEN RAISE EXCEPTION 'No existe la promoción %.', p_clave; END IF;
  IF v_hoy < v_promo.desde THEN
    RAISE EXCEPTION '«%» se puede dar desde el %.', v_promo.nombre, to_char(v_promo.desde, 'DD/MM/YYYY');
  END IF;
  IF v_hoy > v_promo.hasta THEN
    RAISE EXCEPTION '«%» se podía dar hasta el %.', v_promo.nombre, to_char(v_promo.hasta, 'DD/MM/YYYY');
  END IF;

  -- Una cuenta unida a otra recibe en la que se queda.
  v_tit := public.puntos_titular(p_customer_id);
  SELECT c.id, c.name, c.dui, c.acumula_puntos, c.acepta_programa_puntos, c.tipo_persona
    INTO v_cli FROM public.customers c WHERE c.id = v_tit;
  IF NOT FOUND THEN RAISE EXCEPTION 'No existe el cliente %.', p_customer_id; END IF;
  IF public.cliente_es_generico(v_cli.id) THEN
    RAISE EXCEPTION 'Consumidor final no recibe puntos.';
  END IF;
  IF v_cli.tipo_persona IS NOT DISTINCT FROM 'juridica' THEN
    RAISE EXCEPTION 'Sólo las personas reciben puntos, no las empresas.';
  END IF;
  IF v_cli.acumula_puntos IS NOT DISTINCT FROM false THEN
    RAISE EXCEPTION 'Este cliente no acumula puntos.';
  END IF;
  IF v_cli.acepta_programa_puntos IS NOT DISTINCT FROM false THEN
    RAISE EXCEPTION 'Este cliente salió del programa de puntos.';
  END IF;

  v_dui := nullif(regexp_replace(coalesce(v_cli.dui, ''), '\D', '', 'g'), '');
  IF length(v_dui) <> 9 THEN v_dui := NULL; END IF;
  SELECT nullif(regexp_replace(coalesce(e.dui, ''), '\D', '', 'g'), '') INTO v_dui_yo
    FROM public.employees e WHERE e.id = v_quien;
  IF v_dui IS NOT NULL AND v_dui = v_dui_yo THEN
    RAISE EXCEPTION 'No puedes regalarte puntos a ti mismo. Pídeselo a otra persona.';
  END IF;

  INSERT INTO public.puntos_cuenta (customer_id) VALUES (v_tit) ON CONFLICT (customer_id) DO NOTHING;
  -- Fila tomada: dos regalos a la vez sobre la misma cuenta se ponen en fila.
  SELECT saldo INTO v_saldo FROM public.puntos_cuenta WHERE customer_id = v_tit FOR UPDATE;

  -- Una vez por PERSONA: la misma cuenta, o cualquier otra ficha con su DUI.
  SELECT l.ganado_el, l.customer_id, c.name INTO v_ya
    FROM public.puntos_lote l
    JOIN public.customers c ON c.id = l.customer_id
   WHERE l.promocion = v_promo.clave
     AND (l.customer_id = v_tit
          OR (v_dui IS NOT NULL AND regexp_replace(coalesce(c.dui, ''), '\D', '', 'g') = v_dui))
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '%', format('Ya recibió «%s» el %s%s.', v_promo.nombre, to_char(v_ya.ganado_el, 'DD/MM/YYYY'),
      CASE WHEN v_ya.customer_id <> v_tit THEN format(', en la ficha de %s (mismo DUI)', v_ya.name) ELSE '' END);
  END IF;

  -- Los días cuentan desde mañana: dado el 2, se usa hasta el 9 inclusive.
  v_vence := v_hoy + v_promo.dias_vigencia;
  INSERT INTO public.puntos_lote (customer_id, origen, puntos, restantes, ganado_el, vence_el, motivo, creado_por, promocion)
  VALUES (v_tit, 'ajuste', v_promo.puntos, v_promo.puntos, v_hoy, v_vence,
          v_promo.nombre || coalesce(' · ' || nullif(btrim(p_nota), ''), ''), v_quien, v_promo.clave);
  UPDATE public.puntos_cuenta
     SET saldo = saldo + v_promo.puntos, ganados = ganados + v_promo.puntos, updated_at = now()
   WHERE customer_id = v_tit
  RETURNING saldo INTO v_saldo;

  RETURN json_build_object('ok', true, 'puntos', v_promo.puntos, 'vence_el', v_vence,
                           'saldo', v_saldo, 'customer_id', v_tit);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.puntos_regalar_promocion(bigint, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_regalar_promocion(bigint, text, text) TO authenticated, service_role;

-- Las promociones que se pueden dar HOY y si este cliente ya recibió cada una.
CREATE OR REPLACE FUNCTION public.puntos_promociones_de(p_customer_id bigint)
 RETURNS json
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  WITH hoy AS (SELECT (now() AT TIME ZONE 'America/El_Salvador')::date AS d),
  yo AS (
    SELECT public.puntos_titular(p_customer_id) AS tit,
           (SELECT CASE WHEN length(x) = 9 THEN x END
              FROM (SELECT regexp_replace(coalesce(c.dui, ''), '\D', '', 'g') AS x
                      FROM public.customers c WHERE c.id = public.puntos_titular(p_customer_id)) s) AS dui
  )
  SELECT coalesce(json_agg(json_build_object(
           'clave', p.clave, 'nombre', p.nombre, 'puntos', p.puntos,
           'vence_el', hoy.d + p.dias_vigencia,
           'recibido_el', (SELECT min(l.ganado_el) FROM public.puntos_lote l
                             JOIN public.customers c ON c.id = l.customer_id
                            WHERE l.promocion = p.clave
                              AND (l.customer_id = yo.tit
                                   OR (yo.dui IS NOT NULL AND regexp_replace(coalesce(c.dui, ''), '\D', '', 'g') = yo.dui)))
         ) ORDER BY p.desde, p.clave), '[]'::json)
    FROM public.puntos_promocion p, hoy, yo
   WHERE hoy.d BETWEEN p.desde AND p.hasta
     AND (SELECT public.auth_has_module_permission('puntos_ajustar', 'can_view'));
$function$;
REVOKE EXECUTE ON FUNCTION public.puntos_promociones_de(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puntos_promociones_de(bigint) TO authenticated, service_role;

-- 4 · El canje gasta primero lo que vence antes
CREATE OR REPLACE FUNCTION public.puntos_consumir(p_customer_id bigint, p_puntos integer, p_salida_id bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
 SET enable_seqscan TO 'off'
AS $function$
DECLARE
  v_falta integer := p_puntos;
  v_toma  integer;
  r       record;
BEGIN
  IF p_puntos <= 0 THEN RETURN 0; END IF;
  -- Una cuenta unida a otra consume de la que se queda (2026-10-15).
  p_customer_id := public.puntos_titular(p_customer_id);

  -- `FOR UPDATE` sobre los lotes vivos del cliente: dos canjes simultáneos de
  -- la misma persona se ponen en fila en vez de leer los dos el mismo saldo y
  -- gastarlo dos veces. Orden (2026-11-30): primero lo que vence antes —un
  -- regalo de 7 días no se puede quedar detrás de puntos de hace meses—, y a
  -- igual vencimiento, lo más viejo.
  FOR r IN
    SELECT id, restantes FROM public.puntos_lote
    WHERE customer_id = p_customer_id AND restantes > 0
    ORDER BY vence_el, ganado_el, id
    FOR UPDATE
  LOOP
    EXIT WHEN v_falta <= 0;
    v_toma := least(v_falta, r.restantes);
    UPDATE public.puntos_lote SET restantes = restantes - v_toma WHERE id = r.id;
    INSERT INTO public.puntos_salida_lote (salida_id, lote_id, puntos)
      VALUES (p_salida_id, r.id, v_toma)
      ON CONFLICT (salida_id, lote_id) DO UPDATE SET puntos = puntos_salida_lote.puntos + EXCLUDED.puntos;
    v_falta := v_falta - v_toma;
  END LOOP;

  RETURN p_puntos - v_falta;
END;
$function$;

-- Desde la definición VIVA: sólo cambia el ORDER BY (la rama del saldo a favor
-- es larga y no se reescribe a mano).
DO $$
DECLARE v_def text; v_nuevo text;
BEGIN
  v_def := pg_get_functiondef('public.puntos_consumir_canje(bigint,integer,bigint)'::regprocedure);
  v_nuevo := replace(v_def,
    'ORDER BY (origen = ''saldo_favor'') DESC, (origen = ''cupon'') DESC, ganado_el, id',
    'ORDER BY (origen = ''saldo_favor'') DESC, (origen = ''cupon'') DESC, vence_el, ganado_el, id');
  IF v_nuevo = v_def THEN
    RAISE EXCEPTION 'puntos_consumir_canje no tiene el ORDER BY esperado: revisar su definición viva.';
  END IF;
  EXECUTE v_nuevo;

  v_def := pg_get_functiondef('public.puntos_vigilar_irregularidades(boolean)'::regprocedure);
  v_nuevo := replace(v_def,
    'WHERE l.origen = ''ajuste'' AND l.ganado_el >= v_desde AND l.creado_por IS NOT NULL',
    'WHERE l.origen = ''ajuste'' AND l.ganado_el >= v_desde AND l.creado_por IS NOT NULL'
    || E'\n       AND l.promocion IS NULL  -- un regalo de promoción no es un ajuste suelto (2026-11-30)');
  IF v_nuevo = v_def THEN
    RAISE EXCEPTION 'puntos_vigilar_irregularidades no tiene el filtro esperado: revisar su definición viva.';
  END IF;
  EXECUTE v_nuevo;
END $$;
