-- Quitar un feriado: sólo Talento Humano, con motivo y bitácora (usuario,
-- 2026-12-23). Cambiarle cualquier cosa que no sea el nombre lleva
-- el mismo freno; el nombre se corrige como siempre. `holidays` sigue sin policy de borrar para nadie. Va DESPUÉS de
-- fiestas-patronales/1.
SET lock_timeout = '5s';
DO $h$ BEGIN
  IF to_regprocedure('public.asuetos_de_sucursales(date)') IS NULL THEN
    RAISE EXCEPTION 'Falta aplicar antes 1_fiestas_patronales_por_sucursal.sql';
  END IF;
END $h$;

-- Por NOMBRE de cargo, como `cargos_de_administracion`: los números cambian entre bases.
CREATE OR REPLACE FUNCTION public.puede_quitar_feriados()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.employees e JOIN public.roles r ON r.id IN (e.role_id, e.secondary_role_id)
                  WHERE e.id = (SELECT public.auth_employee_id()) AND e.status = 'ACTIVO' AND r.name = 'Jefe/a de Talento Humano')
     AND (SELECT public.auth_no_bloqueado());
$function$;
REVOKE EXECUTE ON FUNCTION public.puede_quitar_feriados() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puede_quitar_feriados() TO authenticated, service_role;

-- De dónde sale el asueto. «codigo»: CT art. 190. «decreto»: D. L. 339 de 2016
-- (10 de mayo) y D. L. 208 de 2012 (17 de junio). «local»: la fiesta principal
-- del lugar, mismo art. 190. NULL: no está entre los de ley.
CREATE OR REPLACE FUNCTION public.asueto_base_legal(p_fecha date, p_tipo text)
 RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path TO 'public', 'extensions'
AS $function$
DECLARE y int := extract(year FROM p_fecha); a int := y % 19; b int := y / 100; c int := y % 100;
        h int; l int; m int; n int; v_pascua date;
BEGIN
  IF p_tipo = 'LOCAL' THEN RETURN 'local'; END IF;
  IF to_char(p_fecha, 'MM-DD') IN ('01-01', '05-01', '08-06', '09-15', '11-02', '12-25') THEN RETURN 'codigo'; END IF;
  IF to_char(p_fecha, 'MM-DD') IN ('05-10', '06-17') THEN RETURN 'decreto'; END IF;
  h := (19*a + b - b/4 - (b - (b + 8)/25 + 1)/3 + 15) % 30;
  l := (32 + 2*(b % 4) + 2*(c/4) - h - c % 4) % 7;
  m := (a + 11*h + 22*l) / 451;
  n := h + l - 7*m + 114;
  v_pascua := make_date(y, n / 31, n % 31 + 1);
  RETURN CASE WHEN p_fecha BETWEEN v_pascua - 3 AND v_pascua - 1 THEN 'codigo' END;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.asueto_base_legal(date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.asueto_base_legal(date, text) TO authenticated, service_role;

-- ¿Ya se usó esa fecha para calcular o para pagar? Una que se repite, en
-- cualquier año. Cero filas = no.
CREATE OR REPLACE FUNCTION public.feriado_usado(p_fecha date, p_se_repite boolean, p_sucursales bigint[])
 RETURNS TABLE(dia date, como text) LANGUAGE sql STABLE SET search_path TO 'public', 'extensions'
AS $function$
  SELECT x.dia, x.como FROM (
    SELECT t.work_date AS dia, 'horas' AS como FROM public.timesheets t JOIN public.employees e ON e.id = t.employee_id
     WHERE e.branch_id = ANY (p_sucursales) AND t.work_date <= (now() AT TIME ZONE 'America/El_Salvador')::date
       AND (t.work_date = p_fecha OR (p_se_repite AND to_char(t.work_date, 'MM-DD') = to_char(p_fecha, 'MM-DD')))
    UNION ALL
    SELECT d::date, 'planilla' FROM public.payroll_periods p, generate_series(p.start_date, p.end_date, interval '1 day') d
     WHERE p.status IN ('APPROVED', 'PAID') AND (p.branch_id IS NULL OR p.branch_id = ANY (p_sucursales))
       AND (d::date = p_fecha OR (p_se_repite AND to_char(d, 'MM-DD') = to_char(p_fecha, 'MM-DD')))
  ) x ORDER BY (x.como = 'planilla') DESC, x.dia DESC LIMIT 1;
$function$;
REVOKE EXECUTE ON FUNCTION public.feriado_usado(date, boolean, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.feriado_usado(date, boolean, bigint[]) TO service_role;

-- Lo que el diálogo dice antes de quitarlo, y lo mismo que revisan `quitar_feriado`
-- y `cambiar_feriado`.
CREATE OR REPLACE FUNCTION public.feriado_por_quitar(p_id uuid)
 RETURNS json LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  h public.holidays;
  v_hoy date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_dia date; v_usado date; v_como text; v_sucs bigint[]; v_personas int; v_horario boolean;
BEGIN
  IF NOT public.puede_quitar_feriados() THEN RAISE EXCEPTION 'Sólo Talento Humano puede quitar un feriado.' USING ERRCODE = '42501'; END IF;
  SELECT * INTO h FROM public.holidays WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ese feriado ya no está en la lista.'; END IF;
  v_sucs := CASE WHEN h.type = 'NATIONAL' THEN (SELECT array_agg(id) FROM public.branches) ELSE h.branch_ids END;

  -- El que viene; si no se repite, su propia fecha.
  v_dia := h.holiday_date;
  IF h.is_recurring THEN
    WHILE v_dia < v_hoy LOOP v_dia := (v_dia + interval '1 year')::date; END LOOP;
  END IF;

  SELECT u.dia, u.como INTO v_usado, v_como FROM public.feriado_usado(h.holiday_date, h.is_recurring, v_sucs) u;

  SELECT count(*) FILTER (WHERE (t.d->>'trabaja')::boolean), coalesce(bool_or(t.d IS NOT NULL), false) INTO v_personas, v_horario
    FROM public.employees e CROSS JOIN LATERAL (SELECT public.aviso_turno_de(e.id, v_dia) d) t
   WHERE e.status = 'ACTIVO' AND e.branch_id = ANY (v_sucs) AND coalesce(e.tipo_ficha, 'empleado') = 'empleado';

  RETURN json_build_object('id', h.id, 'nombre', h.name, 'fecha', v_dia, 'se_repite', coalesce(h.is_recurring, false),
    'sucursales', CASE WHEN h.type = 'NATIONAL' THEN NULL ELSE (SELECT json_agg(b.name ORDER BY b.name) FROM public.branches b WHERE b.id = ANY (v_sucs)) END,
    'base', public.asueto_base_legal(h.holiday_date, h.type), 'personas', v_personas, 'hay_horario', v_horario,
    'usado_el', v_usado, 'usado_en', v_como);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.feriado_por_quitar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.feriado_por_quitar(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.quitar_feriado(p_id uuid, p_motivo text)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_yo uuid := public.auth_employee_id(); v_motivo text := btrim(coalesce(p_motivo, '')); v json; h public.holidays;
BEGIN
  IF NOT public.puede_quitar_feriados() THEN RAISE EXCEPTION 'Sólo Talento Humano puede quitar un feriado.' USING ERRCODE = '42501'; END IF;
  IF length(v_motivo) < 10 THEN RAISE EXCEPTION 'Escribe por qué se quita (al menos 10 letras).'; END IF;
  -- Con la fila tomada: dos a la vez no la quitan dos veces.
  PERFORM 1 FROM public.holidays WHERE id = p_id FOR UPDATE;
  v := public.feriado_por_quitar(p_id);
  IF v->>'usado_el' IS NOT NULL THEN
    RAISE EXCEPTION '%', CASE v->>'usado_en' WHEN 'planilla' THEN 'No se puede quitar porque ya se usó: hay una quincena aprobada con ese día.'
                              ELSE 'No se puede quitar porque ya se usó: hay horas calculadas de ese día.' END;
  END IF;
  DELETE FROM public.holidays WHERE id = p_id RETURNING * INTO h;
  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity)
  VALUES (v_yo, (SELECT e.name FROM public.employees e WHERE e.id = v_yo), 'ELIMINAR_FERIADO', p_id::text,
          jsonb_build_object('timeline_title', 'Feriado quitado: ' || h.name, 'dimension', 'HR', 'motivo', v_motivo,
                             'base', v->>'base', 'personas', v->'personas', 'fila', to_jsonb(h)), 'ADMIN_PANEL', 'WARNING');
  RETURN json_build_object('ok', true, 'id', p_id);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.quitar_feriado(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.quitar_feriado(uuid, text) TO authenticated, service_role;
-- Cambiar lo que decide el pago. Devuelve la fila como quedó.
CREATE OR REPLACE FUNCTION public.cambiar_feriado(p_id uuid, p_motivo text, p_fecha date, p_nombre text, p_tipo text,
                                                  p_municipio text, p_sucursales bigint[], p_se_repite boolean)
 RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_yo uuid := public.auth_employee_id(); v_motivo text := btrim(coalesce(p_motivo, '')); v json; v_como text;
  v_antes public.holidays; h public.holidays;
BEGIN
  IF NOT public.puede_quitar_feriados() THEN
    RAISE EXCEPTION 'Sólo Talento Humano puede cambiar algo más que el nombre de un feriado.' USING ERRCODE = '42501';
  END IF;
  IF length(v_motivo) < 10 THEN RAISE EXCEPTION 'Escribe por qué se cambia (al menos 10 letras).'; END IF;
  IF p_fecha IS NULL OR btrim(coalesce(p_nombre, '')) = '' THEN RAISE EXCEPTION 'Falta la fecha o el nombre del feriado.'; END IF;
  SELECT * INTO v_antes FROM public.holidays WHERE id = p_id FOR UPDATE;
  v := public.feriado_por_quitar(p_id);
  v_como := v->>'usado_en';
  IF v_como IS NULL THEN
    -- Tampoco se mueve a un día que ya se calculó sin asueto.
    SELECT u.como INTO v_como FROM public.feriado_usado(p_fecha, p_se_repite,
      CASE WHEN p_tipo = 'NATIONAL' THEN (SELECT array_agg(b.id) FROM public.branches b) ELSE p_sucursales END) u;
  END IF;
  IF v_como IS NOT NULL THEN
    RAISE EXCEPTION '%', CASE v_como WHEN 'planilla' THEN 'No se puede cambiar porque ya se usó: hay una quincena aprobada con ese día.'
                              ELSE 'No se puede cambiar porque ya se usó: hay horas calculadas de ese día.' END;
  END IF;
  UPDATE public.holidays SET holiday_date = p_fecha, name = btrim(p_nombre), type = p_tipo, is_recurring = coalesce(p_se_repite, false),
         municipality = CASE WHEN p_tipo = 'NATIONAL' THEN NULL ELSE nullif(btrim(p_municipio), '') END,
         branch_ids   = CASE WHEN p_tipo = 'NATIONAL' THEN NULL ELSE p_sucursales END
   WHERE id = p_id RETURNING * INTO h;
  INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity)
  VALUES (v_yo, (SELECT e.name FROM public.employees e WHERE e.id = v_yo), 'EDITAR_FERIADO', p_id::text,
          jsonb_build_object('timeline_title', 'Feriado cambiado: ' || h.name, 'dimension', 'HR', 'motivo', v_motivo,
                             'base', v->>'base', 'personas', v->'personas', 'antes', to_jsonb(v_antes), 'ahora', to_jsonb(h)), 'ADMIN_PANEL', 'WARNING');
  RETURN to_json(h);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.cambiar_feriado(uuid, text, date, text, text, text, bigint[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cambiar_feriado(uuid, text, date, text, text, text, bigint[], boolean) TO authenticated, service_role;

-- Por la tabla directa sólo se corrige el nombre. INVOKER a
-- propósito: dentro de `cambiar_feriado` quien escribe es el dueño, y pasa.
CREATE OR REPLACE FUNCTION public.holidays_freno_de_cambio()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.holiday_date, NEW.type, NEW.municipality, coalesce(NEW.is_recurring, false), (SELECT array_agg(x ORDER BY x) FROM unnest(NEW.branch_ids) x))
         IS DISTINCT FROM
         (OLD.holiday_date, OLD.type, OLD.municipality, coalesce(OLD.is_recurring, false), (SELECT array_agg(x ORDER BY x) FROM unnest(OLD.branch_ids) x)) THEN
    RAISE EXCEPTION 'Sólo Talento Humano puede cambiar algo más que el nombre de un feriado.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.holidays_freno_de_cambio() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_holidays_freno_de_cambio ON public.holidays;
CREATE TRIGGER trg_holidays_freno_de_cambio BEFORE UPDATE ON public.holidays
  FOR EACH ROW EXECUTE FUNCTION public.holidays_freno_de_cambio();
NOTIFY pgrst, 'reload schema';
