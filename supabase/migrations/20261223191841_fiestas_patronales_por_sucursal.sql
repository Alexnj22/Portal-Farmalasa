-- Fiestas patronales por sucursal (CT Arts. 190-192).
-- `holidays` sigue siendo la ÚNICA fuente de las fechas. Un feriado LOCAL dice
-- en `branch_ids` en qué sucursales vale; se cambia desde Horarios → Feriados.
-- No toca `asueto_nacional(date)`: esa sigue contestando sólo los nacionales.
SET lock_timeout = '5s';

ALTER TABLE public.holidays ADD COLUMN IF NOT EXISTS branch_ids bigint[];
COMMENT ON COLUMN public.holidays.branch_ids IS
  'Sucursales donde vale un feriado LOCAL (fiesta patronal). NULL en los nacionales: valen para todas.';

-- Una sucursal que no existe dejaría la fiesta sin efecto y sin error.
CREATE OR REPLACE FUNCTION public.holidays_sucursales_existen()
 RETURNS trigger LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $$
BEGIN
  IF NEW.branch_ids IS NOT NULL AND EXISTS (
       SELECT 1 FROM unnest(NEW.branch_ids) x(id)
        WHERE NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = x.id)) THEN
    RAISE EXCEPTION 'Una de las sucursales del feriado no existe.' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.holidays_sucursales_existen() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_holidays_sucursales_existen ON public.holidays;
CREATE TRIGGER trg_holidays_sucursales_existen
  BEFORE INSERT OR UPDATE OF branch_ids ON public.holidays
  FOR EACH ROW EXECUTE FUNCTION public.holidays_sucursales_existen();

-- Lo que decidió el usuario (2026-12-23). Las cuatro filas ya existen en
-- producción; en una base nueva se siembran.
WITH f(fecha, nombre, municipio, sucursales) AS (VALUES
  (date '2026-02-02', 'Fiestas Patronales (Virgen de Candelaria)',   'Nueva Concepción', ARRAY[29]::bigint[]),
  (date '2026-03-19', 'Fiestas Patronales (San José)',               'Agua Caliente',    ARRAY[2]::bigint[]),
  (date '2026-06-24', 'Fiestas Patronales (San Juan Bautista)',      'Chalatenango',     ARRAY[4,25,27,30,32]::bigint[]),
  (date '2026-12-30', 'Fiestas Patronales (Inmaculada Concepción)',  'El Paraíso',       ARRAY[28]::bigint[])
), puestas AS (
  UPDATE public.holidays h SET branch_ids = f.sucursales
    FROM f
   WHERE h.type = 'LOCAL' AND h.municipality = f.municipio AND h.holiday_date = f.fecha
  RETURNING h.holiday_date
)
INSERT INTO public.holidays (holiday_date, name, type, municipality, is_recurring, branch_ids)
SELECT f.fecha, f.nombre, 'LOCAL', f.municipio, true, f.sucursales
  FROM f
 WHERE NOT EXISTS (SELECT 1 FROM public.holidays h
                    WHERE h.type = 'LOCAL' AND h.municipality = f.municipio AND h.holiday_date = f.fecha)
   AND NOT EXISTS (SELECT 1 FROM unnest(f.sucursales) s(id)
                    WHERE NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = s.id));

-- Nacional: todas, sin municipio ni lista. Local: su municipio y al menos una
-- sucursal. (`asueto_nacional` reconoce el nacional por «sin municipio»: un
-- local sin municipio se pagaría en todas.)
ALTER TABLE public.holidays DROP CONSTRAINT IF EXISTS holidays_alcance_check;
ALTER TABLE public.holidays ADD CONSTRAINT holidays_alcance_check CHECK (
  (type = 'NATIONAL' AND municipality IS NULL AND branch_ids IS NULL)
  OR (type = 'LOCAL' AND btrim(coalesce(municipality, '')) <> '' AND coalesce(cardinality(branch_ids), 0) > 0));

-- Las sucursales con asueto ese día: todas si es nacional; si es fiesta
-- patronal, las suyas. Cero filas = se leyó bien y nadie tiene asueto.
-- Si el calendario o las sucursales no se pueden leer, LANZA: una lista vacía
-- pagaría el día como cualquier otro sin que nadie se entere.
CREATE OR REPLACE FUNCTION public.asuetos_de_sucursales(p_fecha date)
 RETURNS TABLE(branch_id bigint, nombre text, tipo text)
 LANGUAGE plpgsql STABLE
 SET search_path TO 'public', 'extensions'
AS $$
BEGIN
  IF p_fecha IS NULL THEN
    RAISE EXCEPTION 'Falta la fecha para buscar los asuetos.' USING ERRCODE = '22004';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.holidays) OR NOT EXISTS (SELECT 1 FROM public.branches) THEN
    RAISE EXCEPTION 'No se pudo leer el calendario de asuetos.' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
  SELECT DISTINCT ON (b.id) b.id, h.name, h.type
    FROM public.holidays h
    JOIN public.branches b ON h.type = 'NATIONAL' OR b.id = ANY (h.branch_ids)
   WHERE h.holiday_date = p_fecha
      OR (coalesce(h.is_recurring, false)
          AND extract(month FROM h.holiday_date) = extract(month FROM p_fecha)
          AND extract(day   FROM h.holiday_date) = extract(day   FROM p_fecha))
   ORDER BY b.id, (h.type = 'NATIONAL') DESC, (h.holiday_date = p_fecha) DESC, h.name;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.asuetos_de_sucursales(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.asuetos_de_sucursales(date) TO authenticated, service_role;

-- El resumen diario de la sucursal comparaba el municipio del feriado
-- («Chalatenango») con el de la sucursal («Chalatenango Sur»): nunca coincidían
-- y la fiesta patronal no salía. Ahora lee la misma función.
DO $do$
DECLARE v text; n text;
BEGIN
  v := pg_get_functiondef('public.resumen_sala_indicadores(bigint,date)'::regprocedure);
  n := replace(v, 'public.resumen_sala_feriado(p_fecha, v_muni)',
                  '(SELECT a.nombre FROM public.asuetos_de_sucursales(p_fecha) a WHERE a.branch_id = p_branch_id)');
  n := replace(n, 'public.resumen_sala_feriado(d.date, v_muni) IS NULL',
                  'NOT EXISTS (SELECT 1 FROM public.asuetos_de_sucursales(d.date) a WHERE a.branch_id = p_branch_id)');
  IF n ~ 'resumen_sala_feriado' OR n !~ 'asuetos_de_sucursales\(p_fecha\)' OR n !~ 'asuetos_de_sucursales\(d\.date\)' THEN
    RAISE EXCEPTION 'resumen_sala_indicadores cambió: revisar el reemplazo antes de aplicar.';
  END IF;
  EXECUTE n;
END $do$;
