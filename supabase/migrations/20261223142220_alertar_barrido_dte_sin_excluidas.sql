SET lock_timeout = '5s';

-- El aviso «el envío al MH no corrió anoche» contaba como esperando las
-- facturas que se decidió no enviar. Sólo cambia ese conteo.
DO $mig$
DECLARE
  v text := pg_get_functiondef('public.alertar_barrido_dte()'::regprocedure);
  a constant text := 'SELECT count(*) INTO v_esperando
          FROM public.sales_invoices
         WHERE (estado = ''NULA'' AND recibido_mh LIKE repeat(''_'', 40))
            OR (estado NOT IN (''NULA'', ''DTE INVALIDADO EN MH'')
                AND (recibido_mh IS NULL OR recibido_mh NOT LIKE repeat(''_'', 40))
                AND NOT public.cof_no_se_envia_mh(tipo_documento, fecha, hora, customer_id));';
  n constant text := 'SELECT count(*) INTO v_esperando
          FROM public.sales_invoices
         WHERE ((estado = ''NULA'' AND recibido_mh LIKE repeat(''_'', 40))
            OR (estado NOT IN (''NULA'', ''DTE INVALIDADO EN MH'')
                AND (recibido_mh IS NULL OR recibido_mh NOT LIKE repeat(''_'', 40))
                AND NOT public.cof_no_se_envia_mh(tipo_documento, fecha, hora, customer_id)))
           -- Las que se decidió no enviar no están esperando (igual que regularizar-dte).
           AND NOT EXISTS (SELECT 1 FROM public.dte_excluidas_del_barrido x WHERE x.invoice_id = sales_invoices.id);';
BEGIN
  IF position('dte_excluidas_del_barrido' IN v) > 0 THEN RETURN; END IF;
  IF (length(v) - length(replace(v, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'alertar_barrido_dte cambió'; END IF;
  EXECUTE replace(v, a, n);
END $mig$;
