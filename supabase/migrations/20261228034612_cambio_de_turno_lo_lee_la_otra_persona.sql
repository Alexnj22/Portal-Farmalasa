SET lock_timeout = '5s';

-- La otra persona de un cambio de turno puede leerlo: tiene que aceptarlo o
-- rechazarlo, y su cargo no siempre ve las solicitudes de los demás.
CREATE POLICY approval_requests_select_cambio_de_turno_par ON public.approval_requests
  FOR SELECT TO authenticated
  USING (type = 'SHIFT_CHANGE' AND metadata->>'targetEmployeeId' = (SELECT public.auth_employee_id())::text);
