-- Nómina: cada pago guarda con qué régimen se calculó. SERVICIOS es el contrato
-- por servicios profesionales: 10 % de renta, sin ISSS ni AFP (usuario,
-- 2026-12-23). La boleta y la edición leen esto y no el contrato de hoy, que
-- puede cambiar después de pagar.
SET lock_timeout = '5s';

ALTER TABLE public.payroll_entries
  ADD COLUMN regimen text NOT NULL DEFAULT 'LABORAL'
    CONSTRAINT payroll_entries_regimen_check CHECK (regimen IN ('LABORAL', 'SERVICIOS')),
  -- Ni ISSS, ni AFP, ni lo que nace de una jornada, en un pago por servicios.
  ADD CONSTRAINT payroll_entries_por_servicios_check CHECK (
    regimen <> 'SERVICIOS'
    OR (isss_deduction IS NOT DISTINCT FROM 0 AND afp_deduction IS NOT DISTINCT FROM 0
        AND coalesce(night_hours_ordinary, 0) = 0 AND coalesce(night_hours_extra, 0) = 0
        AND coalesce(extra_hours_diurnal, 0) = 0 AND coalesce(extra_hours_nocturnal, 0) = 0
        AND coalesce(holiday_surcharge, 0) = 0 AND coalesce(recargo_descanso_trabajado, 0) = 0
        AND coalesce(vacation_bonus, 0) = 0));

COMMENT ON COLUMN public.payroll_entries.regimen IS
  'Con qué régimen se calculó: LABORAL (ISSS, AFP y renta por tabla) o SERVICIOS (10 % de renta). Sale de employees.contract_type al generar.';
