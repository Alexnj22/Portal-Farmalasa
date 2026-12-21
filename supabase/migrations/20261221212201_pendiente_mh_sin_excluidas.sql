-- venta-a-mano: la cola de Hacienda pregunta «¿se puede transmitir?» (no anulada ni desaparecida), no «¿cuenta como venta?». Filtro heredado tal cual de la definición viva. (Comentario agregado sólo en el archivo; el servidor tiene el resto idéntico.)
-- Pendiente MH: la cola no muestra lo que se decidió no transmitir (2026-12-21).
-- `dte_excluidas_del_barrido` ya la honran el barrido, el reenvío de CCF, las
-- observaciones y los rechazos vigentes; la cola de la pantalla era la única
-- que no. Caso: la 6735144 (CCF, Salud 25), resuelta internamente por decisión
-- del usuario, seguía apareciendo como pendiente. Partida de la definición VIVA
-- (md5 3de587edb0e4e209846ab050b26f0c4c); sólo se agrega el NOT EXISTS.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.get_pending_mh_invoices(p_branch_id bigint DEFAULT NULL::bigint)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v json;
BEGIN
  IF NOT (SELECT public.auth_has_module_permission('facturacion','can_view')) THEN
    RAISE EXCEPTION 'FORBIDDEN: sin permiso para ver Facturación';
  END IF;

  -- `RETURNS json` + `json_agg` (Patrón C de CLAUDE.md): el tope de 1000 filas
  -- de PostgREST no aplica a un único valor JSON, así que la cola entera viaja
  -- en un viaje y sin bucle de `.range()`. `json_agg`, NUNCA `jsonb_agg` —
  -- jsonb arma el binario completo en memoria y spillea a disco.
  SELECT coalesce(json_agg(to_json(t)), '[]'::json) INTO v FROM (
    SELECT si.id, si.branch_id, si.tipo_documento, si.correlativo,
           si.erp_invoice_id, si.cliente, si.fecha, si.hora, si.total,
           si.estado, si.recibido_mh, si.tipo_pago,
           c.categoria AS cliente_categoria
    FROM public.sales_invoices si
    LEFT JOIN public.customers c ON c.id = si.customer_id
    -- Un sello son 40 caracteres. `IS NOT NULL` daba por buena la cadena
    -- 'undefined' y por eso una factura del 16-may-2025 figuró un año como
    -- confirmada; ésta es la misma definición que usa el barrido nocturno.
    WHERE length(si.recibido_mh) IS DISTINCT FROM 40
    -- `<>`/`NOT IN` y no `IS DISTINCT FROM`: con `estado` en NULL la comparación
    -- da NULL y la fila queda afuera, que es lo que hacía el filtro del
    -- navegador. Esas facturas no se pierden — son de la pestaña de
    -- anuladas/estado nulo. Una DESAPARECIDA ya no existe en el origen: no hay
    -- nada que transmitir, y vive en Saltos.
      AND si.estado NOT IN ('NULA', 'DESAPARECIDA EN ORIGEN')
    -- COF de las 6 pm en adelante: no se manda, así que no está pendiente
    -- (2026-10-19). Su evidencia es `get_cof_sin_envio_mh`.
      AND NOT public.cof_no_se_envia_mh(si.tipo_documento, si.fecha, si.hora, si.customer_id)
    -- Lo que se decidió no transmitir (2026-12-21): resuelta internamente.
      AND NOT EXISTS (SELECT 1 FROM public.dte_excluidas_del_barrido x WHERE x.invoice_id = si.id)
      AND (p_branch_id IS NULL OR si.branch_id = p_branch_id)
    ORDER BY si.branch_id, si.fecha, si.hora
  ) t;

  RETURN v;
END;
$function$;

