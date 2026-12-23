SET lock_timeout = '5s';

-- Un día que cambia DESPUÉS de pagado no toca la planilla pagada: la diferencia
-- va a la siguiente, con su motivo y su fecha (usuario, 2026-12-23). También el
-- último día de la quincena, que se calcula en la madrugada siguiente.
-- Exige 0_, 1_ y 2_ de esta carpeta y asistencia_por_resolver.

-- Cómo se pagó cada día: la foto que se toma al aprobar la planilla.
CREATE TABLE IF NOT EXISTS public.planilla_dias_pagados (
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  work_date   date NOT NULL,
  period_id   uuid NOT NULL REFERENCES public.payroll_periods(id),
  tarifa_dia  numeric NOT NULL,
  datos       jsonb,                       -- null: sin calcular todavía, se pagó completo
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS planilla_dias_pagados_periodo ON public.planilla_dias_pagados (period_id);

CREATE TABLE IF NOT EXISTS public.planilla_ajustes (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id     uuid NOT NULL REFERENCES public.employees(id),
  work_date       date NOT NULL,           -- la fecha original; en DESCANSO, el lunes de la semana
  tipo            text NOT NULL DEFAULT 'DIA' CHECK (tipo IN ('DIA', 'DESCANSO')),
  motivo          text NOT NULL,
  antes           jsonb,
  despues         jsonb,
  tarifa_dia      numeric NOT NULL,
  monto_sujeto    numeric NOT NULL DEFAULT 0,   -- sueldo: lleva ISSS, AFP y renta
  monto_no_sujeto numeric NOT NULL DEFAULT 0,   -- extra, nocturno, descanso y asueto trabajados
  banco_diurnas   numeric NOT NULL DEFAULT 0,
  banco_nocturnas numeric NOT NULL DEFAULT 0,
  -- Lo que espera: INCOMPLETA, HORAS_EXTRA, PAGO_EDITADO, AUSENCIA_CON_EVENTO, EN_CONTRA, DESCANSO. Null: listo.
  falta           text,
  decision        text CHECK (decision IN ('APLICAR', 'NO_APLICAR')),
  decision_nota   text,
  decidido_por    uuid,
  decidido_el     timestamptz,
  estado          text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE', 'APLICADO', 'NO_APLICADO', 'LIQUIDADO')),
  period_id       uuid REFERENCES public.payroll_periods(id),   -- la planilla que lo pagó
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
-- Un solo ajuste abierto por persona y día: así no se aplica dos veces.
CREATE UNIQUE INDEX IF NOT EXISTS planilla_ajustes_uno_abierto ON public.planilla_ajustes (employee_id, work_date, tipo) WHERE estado = 'PENDIENTE';
CREATE INDEX IF NOT EXISTS planilla_ajustes_persona ON public.planilla_ajustes (employee_id, work_date);
CREATE INDEX IF NOT EXISTS planilla_ajustes_periodo ON public.planilla_ajustes (period_id) WHERE period_id IS NOT NULL;

ALTER TABLE public.payroll_entries
  ADD COLUMN IF NOT EXISTS tarifa_dia       numeric,                     -- el sueldo diario con que se calculó
  ADD COLUMN IF NOT EXISTS ajuste_sujeto    numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ajuste_no_sujeto numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ajustes_detalle  jsonb   NOT NULL DEFAULT '[]';

-- Sólo se leen, y con el permiso de la planilla: llevan el sueldo.
ALTER TABLE public.planilla_dias_pagados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.planilla_ajustes      ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.planilla_dias_pagados, public.planilla_ajustes FROM anon, authenticated;
GRANT SELECT ON public.planilla_dias_pagados, public.planilla_ajustes TO authenticated, service_role;   -- service_role: el respaldo semanal
DROP POLICY IF EXISTS planilla_dias_pagados_leer ON public.planilla_dias_pagados;
CREATE POLICY planilla_dias_pagados_leer ON public.planilla_dias_pagados FOR SELECT TO authenticated
  USING ((SELECT public.auth_no_bloqueado()) AND (SELECT public.auth_has_module_permission('payroll', 'can_view')) AND (SELECT public.auth_module_scope('payroll')) = 'ALL');
DROP POLICY IF EXISTS planilla_ajustes_leer ON public.planilla_ajustes;
CREATE POLICY planilla_ajustes_leer ON public.planilla_ajustes FOR SELECT TO authenticated
  USING ((SELECT public.auth_no_bloqueado()) AND (SELECT public.auth_has_module_permission('payroll', 'can_view')) AND (SELECT public.auth_module_scope('payroll')) = 'ALL');

-- Lo que un día tiene que ver con el pago, siempre con la misma forma: así dos
-- días se comparan enteros. Null = día trabajado normal y completo.
CREATE OR REPLACE FUNCTION public.dia_para_pago(p jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT jsonb_build_object(
    'ausente',   coalesce((p->>'is_absent')::boolean, false) AND coalesce(p->>'absence_type', '') = '',
    'clase',     CASE WHEN coalesce((p->>'is_holiday_worked')::boolean, false) THEN 'ASUETO'
                      WHEN coalesce((p->>'is_rest_day_worked')::boolean, false) THEN 'DESCANSO' ELSE 'NORMAL' END,
    -- Las regulares sólo se pagan aparte en descanso o asueto.
    'regulares', CASE WHEN coalesce((p->>'is_holiday_worked')::boolean, false) OR coalesce((p->>'is_rest_day_worked')::boolean, false)
                      THEN round(coalesce((p->>'regular_hours')::numeric, 0), 2) ELSE 0 END,
    'nocturnas', round(coalesce((p->>'nocturnal_hours')::numeric, 0), 2),
    'extra',     round(coalesce((p->>'overtime_hours')::numeric, 0), 2),
    'extra_noc', round(least(coalesce((p->>'overtime_hours')::numeric, 0), coalesce((p->>'nocturnal_overtime_hours')::numeric, 0)), 2),
    'decision',  CASE WHEN coalesce((p->>'overtime_hours')::numeric, 0) > 0 THEN p->>'extra_decision' END);
$function$;

-- Lo que paga un día. Gemela de `pagoDelDia` (src/utils/reglasDePago.js) más el
-- día de sueldo que se descuenta por ausencia: se mueven juntas.
CREATE OR REPLACE FUNCTION public.pago_de_dia(p_dia jsonb, p_tarifa_dia numeric)
 RETURNS TABLE (sujeto numeric, no_sujeto numeric, banco_diurnas numeric, banco_nocturnas numeric)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE WHEN (d->>'ausente')::boolean THEN -p_tarifa_dia ELSE 0 END,
         CASE WHEN d->>'clase' = 'NORMAL' THEN 0 ELSE reg * h * f END
           + noc * h * f * 0.25                                                   -- CT Art. 168
           + CASE WHEN d->>'decision' = 'PAGO' THEN (ex - exn) * h * f * 2 + exn * h * f * 2.5 ELSE 0 END,   -- CT Art. 169
         CASE WHEN d->>'decision' = 'BANCO' THEN ex - exn ELSE 0 END,
         CASE WHEN d->>'decision' = 'BANCO' THEN exn ELSE 0 END
    FROM (SELECT p_dia AS d, round(p_tarifa_dia / 8, 4) AS h,
                 CASE p_dia->>'clase' WHEN 'ASUETO' THEN 2 WHEN 'DESCANSO' THEN 1.5 ELSE 1 END AS f,
                 (p_dia->>'regulares')::numeric AS reg, (p_dia->>'nocturnas')::numeric AS noc,
                 (p_dia->>'extra')::numeric AS ex, (p_dia->>'extra_noc')::numeric AS exn) x;
$function$;

-- Qué espera un ajuste antes de sumarse. Null: nada.
CREATE OR REPLACE FUNCTION public.ajuste_falta(p_employee_id uuid, p_fecha date, p_period_id uuid, p_nuevo jsonb, p_incompleta boolean,
                                               p_sujeto numeric, p_no_sujeto numeric, p_banco_diurnas numeric, p_banco_nocturnas numeric)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT CASE
    WHEN p_incompleta THEN 'INCOMPLETA'
    WHEN (p_nuevo->>'extra')::numeric > 0 AND p_nuevo->>'decision' IS NULL THEN 'HORAS_EXTRA'
    -- Ese pago se corrigió a mano: puede que esta diferencia ya vaya adentro.
    WHEN EXISTS (SELECT 1 FROM public.payroll_entries e WHERE e.period_id = p_period_id AND e.employee_id = p_employee_id AND e.status = 'EDITED') THEN 'PAGO_EDITADO'
    -- Una ausencia con incapacidad o suspensión puede haberse pagado o no: la mira alguien.
    WHEN p_sujeto <> 0 AND (
         EXISTS (SELECT 1 FROM public.employee_events ev WHERE ev.employee_id = p_employee_id AND ev.type IN ('DISABILITY', 'SUSPENSION')
                    AND ev.date <= p_fecha AND left(coalesce(nullif(ev.metadata->>'endDate', ''), ev.date::text), 10) >= p_fecha::text)
      OR EXISTS (SELECT 1 FROM public.approval_requests r WHERE r.employee_id = p_employee_id AND r.type = 'DISABILITY' AND r.status IN ('APPROVED', 'PENDING')
                    AND left(coalesce(nullif(r.metadata->>'startDate', ''), r.metadata->>'date'), 10) <= p_fecha::text
                    AND left(coalesce(nullif(r.metadata->>'endDate', ''), r.metadata->>'startDate', r.metadata->>'date'), 10) >= p_fecha::text)) THEN 'AUSENCIA_CON_EVENTO'
    -- CT Arts. 132 y 134: lo pagado de más no se descuenta solo.
    WHEN p_sujeto < 0 OR p_no_sujeto < 0 OR p_banco_diurnas < 0 OR p_banco_nocturnas < 0 THEN 'EN_CONTRA' END;
$function$;
REVOKE EXECUTE ON FUNCTION public.ajuste_falta(uuid, date, uuid, jsonb, boolean, numeric, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated;

-- La diferencia de un día ya pagado. La calcula siempre contra lo pagado más los
-- ajustes ya aplicados: repetirla da lo mismo, y si no hay diferencia, no hay
-- ajuste. Devuelve NO_PAGADO si el día no está en ninguna planilla aprobada.
CREATE OR REPLACE FUNCTION public.registrar_ajuste_de_dia(p_employee_id uuid, p_fecha date, p_datos jsonb, p_motivo text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pagado  public.planilla_dias_pagados%ROWTYPE;
  v_abierto public.planilla_ajustes%ROWTYPE;
  v_antes   jsonb;
  v_nuevo   jsonb := public.dia_para_pago(p_datos);
  v_a       record;
  v_d       record;
  v_falta   text;
  v_suj     numeric;
  v_no      numeric;
  v_igual   boolean;
  v_lunes   date := p_fecha - (extract(isodow FROM p_fecha)::int - 1);
  v_tarde   int;
  v_falto   boolean;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('planilla-aprobar'));   -- espera a la planilla que se está aprobando
  SELECT * INTO v_pagado FROM public.planilla_dias_pagados WHERE employee_id = p_employee_id AND work_date = p_fecha FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NO_PAGADO'; END IF;
  -- Un pago por servicios no depende de las horas ni de las ausencias.
  IF EXISTS (SELECT 1 FROM public.payroll_entries e WHERE e.period_id = v_pagado.period_id AND e.employee_id = p_employee_id AND e.regimen = 'SERVICIOS') THEN
    RETURN 'POR_SERVICIOS';
  END IF;

  -- El abierto se toma ANTES de leer lo aplicado: si lo están pagando, se espera.
  SELECT * INTO v_abierto FROM public.planilla_ajustes
   WHERE employee_id = p_employee_id AND work_date = p_fecha AND tipo = 'DIA' AND estado = 'PENDIENTE' FOR UPDATE;
  v_antes := coalesce((SELECT a.despues FROM public.planilla_ajustes a
                        WHERE a.employee_id = p_employee_id AND a.work_date = p_fecha AND a.tipo = 'DIA' AND a.estado IN ('APLICADO', 'LIQUIDADO')
                        ORDER BY a.id DESC LIMIT 1), v_pagado.datos);

  -- Lo pagado, en la forma corta (un ajuste aplicado ya la tiene).
  v_antes := CASE WHEN v_antes ? 'clase' THEN v_antes ELSE public.dia_para_pago(v_antes) || jsonb_build_object('minutos_tarde', coalesce((v_antes->>'late_minutes')::int, 0)) END;
  -- Las mismas horas extra conservan lo que ya se decidió sobre ellas.
  IF (v_nuevo->>'extra')::numeric > 0 AND v_nuevo->>'decision' IS NULL THEN
    v_nuevo := v_nuevo || jsonb_build_object('decision', CASE
      WHEN v_abierto.id IS NOT NULL AND v_abierto.despues->'extra' = v_nuevo->'extra' THEN v_abierto.despues->'decision'
      WHEN v_antes->'extra' = v_nuevo->'extra' THEN v_antes->'decision' ELSE 'null'::jsonb END);
  END IF;
  -- Más lo que lee la semana.
  v_nuevo := v_nuevo || jsonb_build_object('minutos_tarde', coalesce((p_datos->>'late_minutes')::int, 0));
  v_igual := (v_antes - 'minutos_tarde') = (v_nuevo - 'minutos_tarde');

  SELECT * INTO v_a FROM public.pago_de_dia(v_antes, v_pagado.tarifa_dia);
  SELECT * INTO v_d FROM public.pago_de_dia(v_nuevo, v_pagado.tarifa_dia);
  v_suj := round(v_d.sujeto - v_a.sujeto, 2);
  v_no  := round(v_d.no_sujeto - v_a.no_sujeto, 2);
  v_falta := public.ajuste_falta(p_employee_id, p_fecha, v_pagado.period_id, v_nuevo, coalesce(p_datos->>'status', '') = 'INCOMPLETE',
                                v_suj, v_no, v_d.banco_diurnas - v_a.banco_diurnas, v_d.banco_nocturnas - v_a.banco_nocturnas);

  IF v_igual AND v_falta IS DISTINCT FROM 'INCOMPLETA' THEN
    DELETE FROM public.planilla_ajustes WHERE id = v_abierto.id AND estado = 'PENDIENTE';
  ELSIF v_abierto.id IS NULL AND EXISTS (SELECT 1 FROM public.planilla_ajustes a WHERE a.employee_id = p_employee_id AND a.work_date = p_fecha
           AND a.tipo = 'DIA' AND a.estado = 'NO_APLICADO' AND a.despues = v_nuevo AND a.antes = v_antes) THEN
    NULL;                                    -- ya se decidió no aplicarlo
  ELSIF v_abierto.id IS NULL THEN
    INSERT INTO public.planilla_ajustes (employee_id, work_date, motivo, antes, despues, tarifa_dia, monto_sujeto, monto_no_sujeto, banco_diurnas, banco_nocturnas, falta)
    VALUES (p_employee_id, p_fecha, p_motivo, v_antes, v_nuevo, v_pagado.tarifa_dia, v_suj, v_no,
            v_d.banco_diurnas - v_a.banco_diurnas, v_d.banco_nocturnas - v_a.banco_nocturnas, v_falta);
  ELSIF v_abierto.despues IS DISTINCT FROM v_nuevo OR (v_abierto.falta IS NOT DISTINCT FROM 'INCOMPLETA') <> (v_falta IS NOT DISTINCT FROM 'INCOMPLETA') THEN
    -- Cambió otra vez: lo decidido era sobre otra diferencia.
    UPDATE public.planilla_ajustes
       SET motivo = p_motivo, antes = v_antes, despues = v_nuevo, monto_sujeto = v_suj, monto_no_sujeto = v_no,
           banco_diurnas = v_d.banco_diurnas - v_a.banco_diurnas, banco_nocturnas = v_d.banco_nocturnas - v_a.banco_nocturnas,
           falta = v_falta, decision = NULL, decision_nota = NULL, decidido_por = NULL, decidido_el = NULL, updated_at = now()
     WHERE id = v_abierto.id AND estado = 'PENDIENTE';
  END IF;

  -- La semana perdió el pago del descanso por tardanza o ausencia y con esto ya
  -- no lo perdería: vuelve a «por decidir». No se devuelve sola.
  IF EXISTS (SELECT 1 FROM public.descanso_semanal_decisiones x WHERE x.employee_id = p_employee_id AND x.semana = v_lunes AND x.decision = 'PIERDE')
     AND EXISTS (SELECT 1 FROM public.planilla_dias_pagados q WHERE q.employee_id = p_employee_id AND q.work_date = v_lunes + 6) THEN
    SELECT coalesce(sum(z.tarde), 0), coalesce(bool_or(z.falto), false) INTO v_tarde, v_falto
      FROM (SELECT coalesce((a.despues->>'minutos_tarde')::int, t.late_minutes, 0) AS tarde,
                   coalesce((a.despues->>'ausente')::boolean, coalesce(t.is_absent, false) AND coalesce(t.absence_type, '') = '') AS falto
              FROM generate_series(v_lunes, v_lunes + 6, interval '1 day') g
              LEFT JOIN public.timesheets t ON t.employee_id = p_employee_id AND t.work_date = g::date
              LEFT JOIN LATERAL (SELECT y.despues FROM public.planilla_ajustes y WHERE y.employee_id = p_employee_id AND y.work_date = g::date AND y.tipo = 'DIA'
                                  ORDER BY y.id DESC LIMIT 1) a ON true
             WHERE g::date <> p_fecha
            UNION ALL SELECT (v_nuevo->>'minutos_tarde')::int, (v_nuevo->>'ausente')::boolean) z;
    IF v_tarde <= 10 AND NOT v_falto THEN     -- RIT Art. 26
      IF NOT EXISTS (SELECT 1 FROM public.planilla_ajustes a WHERE a.employee_id = p_employee_id AND a.work_date = v_lunes AND a.tipo = 'DESCANSO') THEN
        INSERT INTO public.planilla_ajustes (employee_id, work_date, tipo, motivo, tarifa_dia, monto_sujeto, falta)
        VALUES (p_employee_id, v_lunes, 'DESCANSO', p_motivo, v_pagado.tarifa_dia, round(v_pagado.tarifa_dia, 2), 'DESCANSO');
      END IF;
    ELSE
      DELETE FROM public.planilla_ajustes a WHERE a.employee_id = p_employee_id AND a.work_date = v_lunes AND a.tipo = 'DESCANSO' AND a.estado = 'PENDIENTE';
    END IF;
  END IF;
  RETURN CASE WHEN v_igual THEN 'SIN_DIFERENCIA' ELSE 'AJUSTE' END;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.registrar_ajuste_de_dia(uuid, date, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_ajuste_de_dia(uuid, date, jsonb, text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.dia_para_pago(jsonb), public.pago_de_dia(jsonb, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dia_para_pago(jsonb), public.pago_de_dia(jsonb, numeric) TO authenticated, service_role;

-- El último día nace en la madrugada siguiente, y lo que se decide sobre él
-- (horas extra, corrección) llega por la misma tabla.
CREATE OR REPLACE FUNCTION public.timesheets_a_ajuste()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_viejo  jsonb;
  v_ultimo jsonb;
BEGIN
  -- Aprobar el día o tocar una nota no cambia lo que se paga.
  IF TG_OP = 'UPDATE' THEN
    v_viejo := public.dia_para_pago(to_jsonb(OLD)) || jsonb_build_object('minutos_tarde', coalesce(OLD.late_minutes, 0));
    IF v_viejo = public.dia_para_pago(to_jsonb(NEW)) || jsonb_build_object('minutos_tarde', coalesce(NEW.late_minutes, 0))
       AND (OLD.status = 'INCOMPLETE') IS NOT DISTINCT FROM (NEW.status = 'INCOMPLETE') THEN
      RETURN NULL;
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('planilla-aprobar'));   -- espera a la planilla que se está aprobando
  IF NOT EXISTS (SELECT 1 FROM public.planilla_dias_pagados q WHERE q.employee_id = NEW.employee_id AND q.work_date = NEW.work_date) THEN RETURN NULL; END IF;

  -- Una corrección confirmada guarda el día bueno en el ajuste y no en esta fila.
  -- Decidir sobre la fila vieja borraría ese ajuste.
  IF TG_OP = 'UPDATE' THEN
    SELECT a.despues INTO v_ultimo FROM public.planilla_ajustes a
     WHERE a.employee_id = NEW.employee_id AND a.work_date = NEW.work_date AND a.tipo = 'DIA' ORDER BY a.id DESC LIMIT 1;
    IF v_ultimo IS NOT NULL AND (v_ultimo - 'decision') IS DISTINCT FROM (v_viejo - 'decision') THEN
      RAISE EXCEPTION 'El % ya se pagó y tiene un ajuste. Decídelo en Nómina.', to_char(NEW.work_date, 'DD/MM/YYYY') USING ERRCODE = 'P0001';
    END IF;
  END IF;
  PERFORM public.registrar_ajuste_de_dia(NEW.employee_id, NEW.work_date, to_jsonb(NEW),
    CASE WHEN TG_OP = 'INSERT' THEN 'Día calculado después de pagar' ELSE 'El día cambió después de pagar' END);
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.timesheets_a_ajuste() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS timesheets_a_ajuste ON public.timesheets;
CREATE TRIGGER timesheets_a_ajuste AFTER INSERT OR UPDATE ON public.timesheets
  FOR EACH ROW EXECUTE FUNCTION public.timesheets_a_ajuste();

-- Editar a mano un pago ya aprobado: sus ajustes listos vuelven a esperar, por
-- si lo editado es la misma diferencia.
CREATE OR REPLACE FUNCTION public.pago_editado_frena_ajustes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  UPDATE public.planilla_ajustes a
     SET falta = 'PAGO_EDITADO', decision = NULL, decision_nota = NULL, decidido_por = NULL, decidido_el = NULL, updated_at = now()
    FROM public.payroll_periods p
   WHERE p.id = NEW.period_id AND coalesce(p.status, 'DRAFT') <> 'DRAFT'
     AND a.employee_id = NEW.employee_id AND a.estado = 'PENDIENTE' AND a.falta IS NULL
     AND EXISTS (SELECT 1 FROM public.planilla_dias_pagados q WHERE q.employee_id = a.employee_id AND q.period_id = p.id
                    AND q.work_date BETWEEN a.work_date AND a.work_date + CASE WHEN a.tipo = 'DESCANSO' THEN 6 ELSE 0 END);
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.pago_editado_frena_ajustes() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS pago_editado_frena_ajustes ON public.payroll_entries;
CREATE TRIGGER pago_editado_frena_ajustes AFTER UPDATE ON public.payroll_entries
  FOR EACH ROW WHEN (NEW.status = 'EDITED' AND NEW.net_pay IS DISTINCT FROM OLD.net_pay) EXECUTE FUNCTION public.pago_editado_frena_ajustes();

-- Al aprobar: la foto de cada día, y los ajustes sumados quedan pagados.
CREATE OR REPLACE FUNCTION public.planilla_guardar_lo_pagado()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_n int;
BEGIN
  IF NOT (coalesce(OLD.status, 'DRAFT') = 'DRAFT' AND NEW.status = 'APPROVED') THEN RETURN NULL; END IF;
  SELECT count(DISTINCT q.employee_id) INTO v_n FROM public.planilla_dias_pagados q
    JOIN public.payroll_entries e ON e.period_id = NEW.id AND e.employee_id = q.employee_id
   WHERE q.work_date BETWEEN NEW.start_date AND NEW.end_date;
  IF v_n > 0 THEN
    RAISE EXCEPTION 'No se puede aprobar la planilla: % ya tiene% días de esas fechas en otra planilla.',
      v_n || CASE WHEN v_n = 1 THEN ' persona' ELSE ' personas' END, CASE WHEN v_n = 1 THEN '' ELSE 'n' END USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.planilla_dias_pagados (employee_id, work_date, period_id, tarifa_dia, datos)
  SELECT e.employee_id, g::date, NEW.id, coalesce(e.tarifa_dia, round(coalesce(p.base_salary, 0)::numeric / 30, 4)),
         CASE WHEN t.id IS NOT NULL THEN to_jsonb(t) END
    FROM public.payroll_entries e
    JOIN public.employees p ON p.id = e.employee_id
   CROSS JOIN generate_series(NEW.start_date, NEW.end_date, interval '1 day') g
    LEFT JOIN public.timesheets t ON t.employee_id = e.employee_id AND t.work_date = g::date
   WHERE e.period_id = NEW.id AND (p.hire_date IS NULL OR g::date >= p.hire_date);

  UPDATE public.planilla_ajustes a
     SET estado = 'APLICADO', period_id = NEW.id, updated_at = now()
    FROM public.payroll_entries e
   WHERE e.period_id = NEW.id AND e.employee_id = a.employee_id AND a.estado = 'PENDIENTE' AND a.falta IS NULL
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(e.ajustes_detalle) x WHERE x->>'id' = a.id::text);
  -- Una hoja de pago con un ajuste que ya no está abierto lo pagaría dos veces.
  IF EXISTS (SELECT 1 FROM public.payroll_entries e CROSS JOIN LATERAL jsonb_array_elements(e.ajustes_detalle) x
              WHERE e.period_id = NEW.id AND NOT EXISTS (SELECT 1 FROM public.planilla_ajustes a
                     WHERE a.id::text = x->>'id' AND a.period_id = NEW.id AND a.employee_id = e.employee_id
                       AND a.monto_sujeto = (x->>'sujeto')::numeric AND a.monto_no_sujeto = (x->>'no_sujeto')::numeric
                       AND a.banco_diurnas = (x->>'banco_diurnas')::numeric AND a.banco_nocturnas = (x->>'banco_nocturnas')::numeric)) THEN
    RAISE EXCEPTION 'No se puede aprobar la planilla: un ajuste cambió después de generarla. Vuelve a generarla.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.planilla_guardar_lo_pagado() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS planilla_guardar_lo_pagado ON public.payroll_periods;
CREATE TRIGGER planilla_guardar_lo_pagado AFTER UPDATE OF status ON public.payroll_periods
  FOR EACH ROW EXECUTE FUNCTION public.planilla_guardar_lo_pagado();

-- Talento Humano decide. p_que: PAGO o BANCO (horas extra), APLICAR, NO_APLICAR,
-- o LIQUIDADO (quien ya no trabaja aquí: se le pagó en su finiquito o aparte).
CREATE OR REPLACE FUNCTION public.decidir_ajustes_de_planilla(p_ids bigint[], p_que text, p_nota text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_quien  uuid := public.auth_employee_id();
  v_nombre text;
  v_nota   text := nullif(btrim(coalesce(p_nota, '')), '');
  v_n      int := 0;
  a        public.planilla_ajustes%ROWTYPE;
  v_a      record;
  v_d      record;
BEGIN
  IF v_quien IS NULL OR NOT (SELECT public.auth_can_edit_any(ARRAY['payroll'])) THEN
    RAISE EXCEPTION 'No tienes permiso para decidir ajustes.' USING ERRCODE = '42501';
  END IF;
  IF p_que IS NULL OR p_que NOT IN ('PAGO', 'BANCO', 'APLICAR', 'NO_APLICAR', 'LIQUIDADO') THEN RAISE EXCEPTION 'Decisión no válida.'; END IF;
  IF p_que IN ('APLICAR', 'NO_APLICAR', 'LIQUIDADO') AND v_nota IS NULL THEN RAISE EXCEPTION 'Escribe el motivo.'; END IF;
  SELECT name INTO v_nombre FROM public.employees WHERE id = v_quien;

  FOR a IN SELECT * FROM public.planilla_ajustes WHERE id = ANY (p_ids) AND estado = 'PENDIENTE' ORDER BY id FOR UPDATE LOOP
    IF a.employee_id = v_quien THEN RAISE EXCEPTION 'No puedes decidir tus propios ajustes.'; END IF;
    IF a.falta = 'INCOMPLETA' AND p_que <> 'NO_APLICAR' THEN RAISE EXCEPTION 'Primero corrige la marcación de ese día.'; END IF;
    IF p_que IN ('PAGO', 'BANCO') THEN
      CONTINUE WHEN a.tipo <> 'DIA' OR coalesce((a.despues->>'extra')::numeric, 0) = 0;
      a.despues := a.despues || jsonb_build_object('decision', p_que);
      SELECT * INTO v_a FROM public.pago_de_dia(a.antes, a.tarifa_dia);
      SELECT * INTO v_d FROM public.pago_de_dia(a.despues, a.tarifa_dia);
      a.monto_sujeto := round(v_d.sujeto - v_a.sujeto, 2);
      a.monto_no_sujeto := round(v_d.no_sujeto - v_a.no_sujeto, 2);
      a.banco_diurnas := v_d.banco_diurnas - v_a.banco_diurnas;
      a.banco_nocturnas := v_d.banco_nocturnas - v_a.banco_nocturnas;
      a.falta := public.ajuste_falta(a.employee_id, a.work_date,
        (SELECT q.period_id FROM public.planilla_dias_pagados q WHERE q.employee_id = a.employee_id AND q.work_date = a.work_date),
        a.despues, false, a.monto_sujeto, a.monto_no_sujeto, a.banco_diurnas, a.banco_nocturnas);
    ELSIF p_que = 'LIQUIDADO' THEN
      IF EXISTS (SELECT 1 FROM public.employees e WHERE e.id = a.employee_id AND e.status = 'ACTIVO') THEN
        RAISE EXCEPTION 'Sólo se liquida aparte a quien ya no trabaja aquí.';
      END IF;
      a.estado := 'LIQUIDADO'; a.falta := NULL;
    ELSIF p_que = 'NO_APLICAR' THEN
      a.estado := 'NO_APLICADO'; a.falta := NULL; a.decision := 'NO_APLICAR';
    ELSE
      IF a.falta = 'HORAS_EXTRA' THEN RAISE EXCEPTION 'Primero decide si las horas extra se pagan o van al banco.'; END IF;
      a.falta := NULL; a.decision := 'APLICAR';
    END IF;
    UPDATE public.planilla_ajustes
       SET despues = a.despues, monto_sujeto = a.monto_sujeto, monto_no_sujeto = a.monto_no_sujeto, banco_diurnas = a.banco_diurnas,
           banco_nocturnas = a.banco_nocturnas, falta = a.falta, estado = a.estado, decision = a.decision,
           decision_nota = coalesce(v_nota, decision_nota), decidido_por = v_quien, decidido_el = now(), updated_at = now()
     WHERE id = a.id;
    INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity)
    VALUES (v_quien, v_nombre, 'DECIDIR_AJUSTE_DE_PLANILLA', a.employee_id::text,
            jsonb_build_object('timeline_title', 'Ajuste de planilla', 'dimension', 'HR', 'fecha', a.work_date, 'decision', p_que, 'nota', v_nota, 'ajuste', a.id, 'monto', a.monto_sujeto + a.monto_no_sujeto),
            'ADMIN_PANEL', 'WARNING');
    v_n := v_n + 1;
  END LOOP;
  IF v_n = 0 THEN RAISE EXCEPTION 'No quedaba ningún ajuste por decidir.'; END IF;
  RETURN v_n;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.decidir_ajustes_de_planilla(bigint[], text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decidir_ajustes_de_planilla(bigint[], text, text) TO authenticated, service_role;

-- El freno de la planilla, con los ajustes.
CREATE OR REPLACE FUNCTION public.planilla_falta_para_aprobar(p_planilla uuid)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  -- Los últimos días pueden quedar sin calcular: se calculan en la madrugada
  -- siguiente, y si la quincena termina en domingo se paga antes. Van como ajuste.
  c_ultimos  CONSTANT int := 3;
  v_p        public.payroll_periods%ROWTYPE;
  v_personas uuid[];
  v_jornada  uuid[];   -- las que cobran por su asistencia: sin los contratos por servicios
  v_hoy      date := (now() AT TIME ZONE 'America/El_Salvador')::date;
  v_falta    text[] := '{}';
  v_pend     json;
  v_n        int;
  v_dias     text;
BEGIN
  SELECT * INTO v_p FROM public.payroll_periods WHERE id = p_planilla;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró la planilla.'; END IF;
  SELECT array_agg(e.employee_id), coalesce(array_agg(e.employee_id) FILTER (WHERE e.regimen <> 'SERVICIOS'), '{}')
    INTO v_personas, v_jornada FROM public.payroll_entries e WHERE e.period_id = p_planilla;
  IF v_personas IS NULL THEN RETURN ARRAY['no tiene pagos generados']; END IF;

  IF v_p.end_date - c_ultimos >= v_hoy THEN
    v_falta := v_falta || 'la quincena todavía no termina'::text;
  END IF;

  -- Lo que Talento Humano decide y no pasa por la asistencia.
  SELECT count(*) INTO v_n FROM public.payroll_entries e
   WHERE e.period_id = p_planilla AND (coalesce(e.incapacidad_pendiente_dias, 0) > 0 OR coalesce(e.suspension_pendiente_dias, 0) > 0);
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' persona con incapacidad o suspensión sin decidir' ELSE ' personas con incapacidad o suspensión sin decidir' END);
  END IF;

  -- La misma cuenta que frena el cierre de la quincena.
  v_pend := public.pendientes_de_quincena(v_p.start_date, v_p.end_date, v_jornada);
  v_n := (v_pend->>'total')::int;
  IF v_n IS NULL THEN RAISE EXCEPTION 'No se pudo leer lo pendiente de la quincena. Intenta de nuevo.'; END IF;
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' pendiente en Auditoría de tiempos' ELSE ' pendientes en Auditoría de tiempos' END);
  END IF;

  SELECT count(*) INTO v_n FROM public.timesheets t
   WHERE t.work_date BETWEEN v_p.start_date AND v_p.end_date AND t.employee_id = ANY (v_jornada) AND t.status IS DISTINCT FROM 'APPROVED';
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' día de asistencia sin aprobar' ELSE ' días de asistencia sin aprobar' END);
  END IF;

  -- Un día que nadie tiene calculado: el cálculo de esa madrugada no corrió.
  SELECT count(*), string_agg(to_char(d.dia, 'DD/MM'), ', ' ORDER BY d.dia) INTO v_n, v_dias
    FROM (SELECT g::date AS dia FROM generate_series(v_p.start_date, v_p.end_date, interval '1 day') g) d
   WHERE d.dia < v_hoy AND cardinality(v_jornada) > 0
     AND NOT (d.dia > v_p.end_date - c_ultimos AND d.dia >= v_hoy - 1)   -- el de ayer, si es de los últimos
     AND NOT EXISTS (SELECT 1 FROM public.timesheets t WHERE t.work_date = d.dia AND t.employee_id = ANY (v_jornada));
  IF v_n > 0 THEN
    v_falta := v_falta || (CASE WHEN v_n = 1 THEN 'un día sin calcular (' ELSE v_n || ' días sin calcular (' END || v_dias || ')');
  END IF;

  -- Las horas o una decisión cambiaron después de generar: los montos son viejos.
  SELECT count(DISTINCT e.employee_id) INTO v_n FROM public.payroll_entries e
   WHERE e.period_id = p_planilla AND e.regimen <> 'SERVICIOS'
     AND (EXISTS (SELECT 1 FROM public.timesheets t WHERE t.employee_id = e.employee_id
                     AND t.work_date BETWEEN v_p.start_date AND v_p.end_date
                     AND greatest(t.updated_at, t.created_at) > greatest(e.updated_at, e.created_at))
       OR EXISTS (SELECT 1 FROM public.descanso_semanal_decisiones x WHERE x.employee_id = e.employee_id
                     AND x.semana + 6 BETWEEN v_p.start_date AND v_p.end_date
                     AND greatest(x.updated_at, x.created_at) > greatest(e.updated_at, e.created_at)));
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' persona con horas que cambiaron después de generar la planilla' ELSE ' personas con horas que cambiaron después de generar la planilla' END);
  END IF;

  -- Ajustes de quincenas ya pagadas: decididos, completos y ya sumados.
  SELECT count(*) INTO v_n FROM public.planilla_ajustes a
   WHERE a.estado = 'PENDIENTE' AND a.employee_id = ANY (v_personas)
     AND (a.falta IS NOT NULL
       OR json_array_length(public.asistencia_por_resolver(a.work_date, a.work_date, ARRAY[a.employee_id])->'marcas') > 0);
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' ajuste de una quincena anterior sin decidir' ELSE ' ajustes de quincenas anteriores sin decidir' END);
  END IF;
  SELECT count(*) INTO v_n FROM public.planilla_ajustes a
    JOIN public.payroll_entries e ON e.period_id = p_planilla AND e.employee_id = a.employee_id
   WHERE a.estado = 'PENDIENTE' AND a.falta IS NULL
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(e.ajustes_detalle) x
                      WHERE x->>'id' = a.id::text AND (x->>'sujeto')::numeric = a.monto_sujeto AND (x->>'no_sujeto')::numeric = a.monto_no_sujeto
                        AND (x->>'banco_diurnas')::numeric = a.banco_diurnas AND (x->>'banco_nocturnas')::numeric = a.banco_nocturnas);
  IF v_n > 0 THEN
    v_falta := v_falta || (v_n || CASE WHEN v_n = 1 THEN ' ajuste que no está en la planilla' ELSE ' ajustes que no están en la planilla' END);
  END IF;
  RETURN v_falta;
END;
$function$;
