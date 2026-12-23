SET lock_timeout = '5s';

-- Horas extra sólo si fueron autorizadas (RIT Art. 22; usuario, 2026-12-23).
-- `overtime_hours` pasa a ser SÓLO lo autorizado: la planilla, el banco de horas
-- y el freno del cierre lo leen igual que hoy. Lo que se trabajó de más sin
-- autorización queda aparte: se ve, no se paga y no frena.
-- Para la contadora: el mismo artículo paga con salario básico lo trabajado por
-- fuerza mayor. No está construido; hoy se resuelve editando el pago.
ALTER TABLE public.timesheets
  ADD COLUMN IF NOT EXISTS extra_sin_autorizar_horas          numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS extra_sin_autorizar_nocturna_horas numeric NOT NULL DEFAULT 0,
  -- De dónde salió la autorización: CODIGO, TURNO_EXTRA, HORARIO, TALENTO_HUMANO.
  ADD COLUMN IF NOT EXISTS extra_autorizada_por               text[]  NOT NULL DEFAULT '{}',
  -- La que da Talento Humano después: {por, nombre, el, motivo, horas}. `horas` es
  -- el tope de lo que autorizó: si el día se recalcula, no cubre más que eso.
  ADD COLUMN IF NOT EXISTS extra_autorizacion_th              jsonb;

-- Talento Humano autoriza después, con motivo y su nombre. Varios días a la vez.
CREATE OR REPLACE FUNCTION public.autorizar_horas_extra(p_ids uuid[], p_motivo text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_quien  uuid := public.auth_employee_id();
  v_nombre text;
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_n      integer;
BEGIN
  IF v_quien IS NULL OR NOT (SELECT public.auth_can_edit_any(ARRAY['time_audit'])) THEN
    RAISE EXCEPTION 'No tienes permiso para autorizar horas extra.' USING ERRCODE = '42501';
  END IF;
  IF v_motivo IS NULL OR length(v_motivo) < 5 THEN
    RAISE EXCEPTION 'Escribe por qué se autorizan.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.timesheets t WHERE t.id = ANY (p_ids) AND t.employee_id = v_quien) THEN
    RAISE EXCEPTION 'No puedes autorizar tus propias horas extra.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.timesheets t WHERE t.id = ANY (p_ids) AND t.status = 'APPROVED') THEN
    RAISE EXCEPTION 'Uno de esos días ya está aprobado.';
  END IF;
  SELECT name INTO v_nombre FROM public.employees WHERE id = v_quien;

  WITH tocadas AS (
    UPDATE public.timesheets t
       SET overtime_hours            = coalesce(t.overtime_hours, 0) + t.extra_sin_autorizar_horas,
           nocturnal_overtime_hours  = coalesce(t.nocturnal_overtime_hours, 0) + t.extra_sin_autorizar_nocturna_horas,
           extra_autorizacion_th     = jsonb_build_object('por', v_quien, 'nombre', v_nombre, 'el', now(), 'motivo', v_motivo,
                                          'horas', t.extra_sin_autorizar_horas + coalesce((t.extra_autorizacion_th->>'horas')::numeric, 0)),
           extra_autorizada_por      = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(t.extra_autorizada_por || 'TALENTO_HUMANO'::text) x),
           extra_sin_autorizar_horas = 0,
           extra_sin_autorizar_nocturna_horas = 0,
           -- Son más horas que las que se habían decidido.
           extra_decision = NULL, extra_decidida_por = NULL, extra_decidida_el = NULL,
           updated_at = now()
     WHERE t.id = ANY (p_ids) AND t.extra_sin_autorizar_horas > 0
    RETURNING t.employee_id, t.work_date, t.extra_autorizacion_th
  ), anotadas AS (
    INSERT INTO public.audit_logs (user_id, user_name, action, target_id, details, source, severity)
    SELECT v_quien, v_nombre, 'AUTORIZAR_HORAS_EXTRA', x.employee_id::text,
           jsonb_build_object('timeline_title', 'Horas extra autorizadas', 'dimension', 'HR', 'fecha', x.work_date,
                              'horas', x.extra_autorizacion_th->'horas', 'motivo', v_motivo), 'ADMIN_PANEL', 'WARNING'
      FROM tocadas x RETURNING 1)
  SELECT count(*) INTO v_n FROM anotadas;
  IF v_n = 0 THEN RAISE EXCEPTION 'Esos días no tienen horas por autorizar.'; END IF;
  RETURN v_n;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.autorizar_horas_extra(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.autorizar_horas_extra(uuid[], text) TO authenticated, service_role;

-- Elegir pago o banco: tampoco sobre las propias (usuario, 2026-12-23).
DO $h$ BEGIN
  IF md5(pg_get_functiondef('public.decidir_horas_extra(uuid[],text)'::regprocedure)) NOT IN ('60f17c29f0c5164321fe50b36fdda109', 'e2d7b2c5a3d39de1df6f4e7554b89943') THEN RAISE EXCEPTION 'decidir_horas_extra cambió: partir de la viva.'; END IF;
END $h$;
CREATE OR REPLACE FUNCTION public.decidir_horas_extra(p_ids uuid[], p_decision text)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_quien uuid := public.auth_employee_id();
  v_n     integer;
BEGIN
  IF p_decision IS NOT NULL AND p_decision NOT IN ('PAGO', 'BANCO') THEN
    RAISE EXCEPTION 'Decisión no válida: %', p_decision;
  END IF;
  IF v_quien IS NULL THEN
    RAISE EXCEPTION 'No se pudo saber quién decide.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.timesheets t WHERE t.id = ANY (p_ids) AND t.employee_id = v_quien) THEN
    RAISE EXCEPTION 'No puedes decidir tus propias horas extra.';
  END IF;
  UPDATE public.timesheets
     SET extra_decision     = p_decision,
         extra_decidida_por = CASE WHEN p_decision IS NULL THEN NULL ELSE v_quien END,
         extra_decidida_el  = CASE WHEN p_decision IS NULL THEN NULL ELSE now() END,
         updated_at         = now()
   WHERE id = ANY (p_ids)
     AND coalesce(overtime_hours, 0) > 0;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- Sin permiso, el RLS deja el UPDATE en cero filas sin error: se dice.
  IF v_n = 0 AND coalesce(cardinality(p_ids), 0) > 0 THEN
    RAISE EXCEPTION 'No se guardó ninguna decisión: falta el permiso de editar la auditoría de tiempos, o esos días no tienen horas de más.';
  END IF;
  RETURN v_n;
END;
$function$;
