SET lock_timeout = '5s';

-- Una sucursal oculta, que no se lee, apagaba el filtro previo para
-- todas y se abría cada solicitud aprobada en cada llamada.
CREATE OR REPLACE FUNCTION public.traslados_en_vuelo()
 RETURNS TABLE(erp_sucursal_id integer, erp_product_id integer, unidades numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
    -- MATERIALIZED, y no es cosmético: sin la cerca este CTE se vuelve a
    -- calcular una vez por solicitud de traslado. Ver el encabezado.
    WITH ultima AS MATERIALIZED (
        -- El margen va acá y no en la comparación para que se lea una sola vez
        -- qué significa: «el sistema se leyó, como muy tarde, 15 s antes de que
        -- lo anotáramos».
        SELECT m.erp_sucursal_id AS suc, coalesce(b.oculta, false) AS oculta, u.at
        FROM public.erp_sucursal_map m
        LEFT JOIN public.branches b ON b.id = m.branch_id
        CROSS JOIN LATERAL (
            SELECT max(l.synced_at) - interval '15 seconds' AS at
            FROM public.inventory_sync_log l
            WHERE l.erp_sucursal_id = m.erp_sucursal_id
              AND l.success AND l.is_vencidos = false
        ) u
    ),
    -- Los tres campos del jsonb, UNA vez por fila. `MATERIALIZED` es lo que lo
    -- garantiza: sin la cerca el planificador vuelve a empujar las expresiones
    -- adentro del join y reaparecen las 8,624 extracciones.
    base AS MATERIALIZED (
        SELECT (a.metadata->>'origen_erp_sucursal_id')::integer   AS suc,
               (a.metadata->'erp_traslado'->>'at')::timestamptz   AS traslado_at,
               a.metadata->'items'                                AS items
        FROM public.approval_requests a
        WHERE a.type = 'INVENTORY_TRANSFER_REQUEST'
          AND a.status = 'APPROVED'
          -- Prefiltro exacto: `traslado_at <= updated_at` siempre, así que lo
          -- que no se tocó después de la lectura más vieja no puede estar en
          -- vuelo. Va ANTES de abrir el jsonb (ver el encabezado de la
          -- migración 2026-09-22).
          AND a.updated_at > (SELECT CASE WHEN bool_or(u.at IS NULL) THEN '-infinity'::timestamptz
                                          ELSE min(u.at) END
                                FROM ultima u
                               -- Una sucursal oculta no se lee: sin esto
                               -- apaga el filtro para todas.
                               WHERE NOT u.oculta)
          AND a.metadata ? 'erp_traslado'
          -- Lo que salió del área de vencidos no bajó el estante normal.
          AND NOT coalesce((a.metadata->>'origen_vencidos')::boolean, false)
    ),
    vivos AS MATERIALIZED (
        SELECT b.suc, b.items
        FROM base b
        LEFT JOIN ultima u ON u.suc = b.suc
        WHERE b.traslado_at > coalesce(u.at, '-infinity'::timestamptz)
    )
    -- La expansión del arreglo va DESPUÉS del filtro y no antes: así sólo se
    -- abre el `items` de lo que de verdad está en vuelo. Es además lo que el
    -- plan viejo hacía de hecho (`never executed`), pero por suerte y no por
    -- construcción — otro plan podía abrirlo primero.
    SELECT v.suc,
           (it->>'erp_product_id')::integer,
           sum(coalesce((it->>'cantidad')::numeric, 0) * coalesce((it->>'factor')::numeric, 1))
    FROM vivos v
    CROSS JOIN LATERAL jsonb_array_elements(v.items) it
    GROUP BY 1, 2;
$function$;
