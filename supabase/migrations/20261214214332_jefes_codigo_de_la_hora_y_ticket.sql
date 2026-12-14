SET lock_timeout = '5s';

-- El código de la hora, en el teléfono del jefe de sala (decisión del usuario, 2026-12-14).
--
-- 1) Jefe/a de Sala (19) y Subjefe/a (20) ven el código de SU sucursal
--    (kiosk_pin can_view, alcance BRANCH; auth_yo ya sigue el apoyo y la sala activa).
-- 2) get_kiosk_auth_code devuelve el sufijo SU sólo a quien tiene su_pin/can_view
--    (3, 11, 13): un jefe con el código y el SU se autorizaría a sí mismo.
--    Las pantallas ya muestran el SU sólo con su_pin, así que el jefe ve sólo `code`.
-- 2b) Jefe/a y Subjefe/a de Sala sacan el ticket para volver a vincular un
--    equipo de SU sucursal (kiosco_vincular, alcance BRANCH: kiosco_ticket_emitir
--    ya rechaza otra sucursal con SIN_ALCANCE). El 13 sigue con todas.
-- 3) Se apaga el camino SUPERVISOR_PIN de verify_kiosk_authorization: los 47 PIN
--    de kiosk_credentials se sembraron el 2026-07-29 desde employees.kiosk_pin y
--    nunca se rotaron, así que son el SHA-256 del código público del jefe: un
--    dependiente podía calcularlo y autorizarse solo. Cero autorizaciones buenas
--    en 90 días. kiosk_credentials no se borra (verify_kiosk_pin la lee).

UPDATE public.role_permissions
   SET can_view = true, scope = 'BRANCH', updated_at = now()
 WHERE module_key = 'kiosk_pin' AND role_id IN (19, 20)
   AND (can_view IS DISTINCT FROM true OR scope IS DISTINCT FROM 'BRANCH');

INSERT INTO public.role_permissions (role_id, module_key, can_view, can_edit, can_approve, scope)
SELECT r.id, 'kiosco_vincular', true, true, false, 'BRANCH'
  FROM public.roles r
 WHERE r.id IN (19, 20)
   AND NOT EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = r.id AND rp.module_key = 'kiosco_vincular');
UPDATE public.role_permissions
   SET can_view = true, can_edit = true, scope = 'BRANCH', updated_at = now()
 WHERE module_key = 'kiosco_vincular' AND role_id IN (19, 20)
   AND (NOT can_view OR NOT can_edit OR scope IS DISTINCT FROM 'BRANCH');

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.get_kiosk_auth_code(bigint)'::regprocedure);
  c1 constant text := $q$'su_suffix',   public.kiosk_auth_code_for(v_branch, v_bucket, true),$q$;
BEGIN
  IF v_def LIKE '%su_pin%' THEN
    RAISE NOTICE 'get_kiosk_auth_code: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c1, ''))) / length(c1) <> 1 THEN
    RAISE EXCEPTION 'get_kiosk_auth_code: el trozo no aparece exactamente 1 vez';
  END IF;
  v_def := replace(v_def, c1, $q$-- El SU sólo a quien lo puede ver: un jefe de sala con el código y el SU
        -- se autorizaría a sí mismo.
        'su_suffix',   CASE WHEN (SELECT auth_has_module_permission('su_pin', 'can_view'))
                            THEN public.kiosk_auth_code_for(v_branch, v_bucket, true) END,$q$);
  EXECUTE v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.verify_kiosk_authorization(uuid,uuid,uuid,text)'::regprocedure);
  a constant text := $q$    -- `NOT v_needs_su`: a un jefe o subjefe no lo autoriza el PIN de nadie,$q$;
  b constant text := $q$    INSERT INTO public.kiosk_pin_attempts (device_id, employee_id, succeeded)$q$;
  i int; j int;
BEGIN
  IF v_def NOT LIKE '%SUPERVISOR_PIN%' THEN
    RAISE NOTICE 'verify_kiosk_authorization: ya aplicada'; RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, a, ''))) / length(a) <> 1
     OR (length(v_def) - length(replace(v_def, b, ''))) / length(b) <> 1 THEN
    RAISE EXCEPTION 'verify_kiosk_authorization: un trozo no aparece exactamente 1 vez';
  END IF;
  i := strpos(v_def, a); j := strpos(v_def, b);
  IF j <= i THEN RAISE EXCEPTION 'verify_kiosk_authorization: orden inesperado'; END IF;
  v_def := substr(v_def, 1, i - 1)
        || $q$    -- Sin PIN de jefe (2026-12-14): los PIN guardados salían del código
    -- público y cualquiera los podía calcular. Autoriza sólo el código de la hora.

$q$
        || substr(v_def, j);
  EXECUTE v_def;
END $$;
