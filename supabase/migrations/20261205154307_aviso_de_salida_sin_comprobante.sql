SET lock_timeout = '5s';

-- Un movimiento sin comprobante puede ser una SALIDA (gasto urgente, pago a
-- proveedor sin foto), pero el aviso decía siempre «Ingreso sin comprobante»
-- (2026-12-05, usuario: «en un lugar dice ingreso en otra salida»). Se parte
-- de la definición VIVA y se cambian sólo tres trozos; si alguno no aparece,
-- no se toca nada.
DO $migracion$
DECLARE
    d  text := pg_get_functiondef('public.notificar_solicitud_creada()'::regprocedure);
    n  integer := 0;
    a  text; b text;
BEGIN
    a := $x$WHEN 'CAJA_INGRESO_AUTORIZACION'  THEN 'Ingreso sin comprobante'$x$;
    b := $x$WHEN 'CAJA_INGRESO_AUTORIZACION'  THEN CASE WHEN m->>'sentido' = 'SALIDA' THEN 'Salida sin comprobante' ELSE 'Ingreso sin comprobante' END$x$;
    IF position(a IN d) > 0 THEN d := replace(d, a, b); n := n + 1; END IF;

    a := $x$v_titulo := 'Ingreso sin comprobante';
        v_cuerpo := v_quien || ' anotó ' || v_plata$x$;
    b := $x$v_titulo := CASE WHEN m->>'sentido' = 'SALIDA' THEN 'Salida sin comprobante' ELSE 'Ingreso sin comprobante' END;
        v_cuerpo := v_quien || ' anotó '
                 || CASE WHEN m->>'sentido' = 'SALIDA' THEN 'una salida de ' ELSE 'un ingreso de ' END || v_plata$x$;
    IF position(a IN d) > 0 THEN d := replace(d, a, b); n := n + 1; END IF;

    a := $x$'motivo',    left(v_motivo, 200)));$x$;
    b := $x$'motivo',    left(v_motivo, 200),
        -- ENTRADA | SALIDA de un movimiento sin comprobante (2026-12-05).
        'sentido',   CASE WHEN NEW.type = 'CAJA_INGRESO_AUTORIZACION'
                          THEN coalesce(nullif(m->>'sentido', ''), 'ENTRADA') END));$x$;
    IF position(a IN d) > 0 THEN d := replace(d, a, b); n := n + 1; END IF;

    IF n <> 3 THEN
        RAISE NOTICE 'notificar_solicitud_creada no tiene la forma esperada (% de 3): no se cambia', n;
        RETURN;
    END IF;
    EXECUTE d;
END
$migracion$;

-- Los avisos ya enviados de una salida: el título, el cuerpo y el dato que lee la tarjeta.
UPDATE public.notifications n
   SET title    = replace(n.title, 'Ingreso sin comprobante', 'Salida sin comprobante'),
       body     = replace(n.body, ' anotó $', ' anotó una salida de $'),
       metadata = CASE WHEN n.metadata ? 'solicitud'
                       THEN jsonb_set(n.metadata, '{solicitud,sentido}', '"SALIDA"')
                       ELSE n.metadata END
  FROM public.approval_requests r
 WHERE n.type = 'REQUEST_PENDING'
   AND n.metadata->>'request_type' = 'CAJA_INGRESO_AUTORIZACION'
   AND r.id = (n.metadata->>'request_id')::uuid
   AND r.metadata->>'sentido' = 'SALIDA'
   AND n.title LIKE '%Ingreso sin comprobante%';
