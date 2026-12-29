// Bloque 6.A — capa de datos, entidad "stockParams" (MIN·MAX). Extraído
// de TabMinMax.jsx: 23 llamadas supabase.from(). La inmensa mayoría son
// upserts/updates a product_stock_params con la misma clave compuesta
// (erp_product_id, erp_sucursal_id) — se consolidan en
// upsertStockParams/updateStockParams genéricos (el caller sigue
// armando el payload/patch exacto que ya armaba antes).
import { supabase } from '../supabaseClient';
import { fetchAllRows } from '../utils/supabaseUtils';
import { anotar, conBitacora } from './audit';

const ONCONFLICT = 'erp_product_id,erp_sucursal_id';

// Punto único de verdad para "MIN/MAX efectivo" (publicado + manual, modelo
// aditivo exclusivo de Bodega desde Fase 1 de la auditoría 2026-07-17). Antes
// de esa fase, cada consumidor traía su propia fórmula (algunas con COALESCE
// de reemplazo) — ese fue el bug C-1. Propaga null si no hay base (el caller
// decide su propio fallback: 0 para inputs editables, '—' para displays).
export function effectiveMinMax(base, manual) {
    return base == null ? null : base + (manual ?? 0);
}

// El par efectivo, con la MISMA escalera que aplican `publish_stock_params`,
// el trigger de Bodega y —desde 2026-08-05— `minmax_eff_min`/`minmax_eff_max`
// en la BD: si el MAX pasa de 1, el MIN sube a 1; si el MIN llegó a 1, el MAX
// sube a MIN+1.
//
// Hace falta porque en Bodega el manual es un DELTA sobre la Σ de sucursales, y
// la Σ se mueve sola cuando alguien publica: las restricciones vigilan la base
// (`chk_min_lt_max`) y nadie vigilaba el efectivo, así que un `0·1` de base con
// un delta de +1 quedaba en `0·2` — la combinación que la propia regla prohíbe.
// Medidas 3 así el 2026-08-05, dos nacidas en las publicaciones de ese día.
//
// La escalera NO se puede decidir columna por columna: necesita ver el par. Por
// eso esto y no un cambio dentro de `effectiveMinMax`, que sigue siendo la suma
// y sigue propagando el null de "no hay base" —el llamador elige su fallback,
// 0 para un input, '—' para un display—. Sin par no hay escalera que aplicar.
export function effectiveMinMaxPair(row) {
    const min = effectiveMinMax(row?.min_units, row?.manual_min);
    const max = effectiveMinMax(row?.max_units, row?.manual_max);
    if (min == null || max == null) return { min, max };
    const nMin = Math.max(min, max > 1 ? 1 : 0);
    return { min: nMin, max: nMin >= 1 ? Math.max(max, nMin + 1) : max };
}

// ── product_stock_params ─────────────────────────────────────────────────────

export function upsertStockParams(payload) {
    return supabase.from('product_stock_params').upsert(payload, { onConflict: ONCONFLICT });
}

// Ocultar un producto de Mín·Máx en una sala, y anotarlo (D3, 2026-09-28).
// Oculto queda en -/- PUBLICADO, no en un borrador de 0/0: el borrador era
// inalcanzable —la tabla no lista ocultos y el contador de borradores los
// saltea— así que quedaba pendiente para siempre y bloqueaba el recálculo
// mensual de toda la sucursal.
export function ocultarProductoMinMax(erpProductId, erpSucursalId, contexto = {}) {
    return conBitacora(upsertStockParams({
        erp_product_id: erpProductId,
        erp_sucursal_id: erpSucursalId,
        is_hidden: true,
        min_units: null, max_units: null,
        draft_min: null, draft_max: null, draft_status: 'none',
        updated_at: new Date().toISOString(),
    }), 'MINMAX_HIDE', erpProductId, { sucursal_id: erpSucursalId, ...contexto });
}

// Marcar existencia muerta para traslado o liquidación. No escribe ninguna
// tabla: la marca ES la entrada de la bitácora, así que vive acá y no en la
// pantalla para que cualquier cliente la deje igual. Nunca lanza.
export function marcarAccionStockMuerto(erpProductId, action, contexto = {}) {
    return anotar('DEAD_STOCK_ACTION', erpProductId, { action, ...contexto });
}

// Igual que upsertStockParams pero devuelve la fila escrita. F2.6: el log de
// auditoría de Bodega necesita el delta que NO se editó (manual_min cuando se
// edita el MAX, y viceversa), y get_stock_analysis no devuelve esas columnas —
// registraba `null`. Se resuelve con la fila de vuelta del propio upsert, sin
// round-trip extra y sin agregarle columnas a un RPC de 1.5 s.
export function upsertStockParamsReturning(payload, columns = '*') {
    return supabase.from('product_stock_params').upsert(payload, { onConflict: ONCONFLICT })
        .select(columns).maybeSingle();
}

export function upsertStockParamsBulk(rows) {
    return supabase.from('product_stock_params').upsert(rows, { onConflict: ONCONFLICT });
}

export function updateStockParams(erpProductId, erpSucursalId, patch) {
    return supabase.from('product_stock_params').update(patch)
        .eq('erp_product_id', erpProductId).eq('erp_sucursal_id', erpSucursalId);
}

// El MIN·MAX que se corrige desde un renglón de pedido. No es `updateStockParams`
// a propósito: ese UPDATE pasa por `psp_update`, que con alcance de una sala
// devuelve CERO filas sin error sobre las demás — y desde un pedido se corrige
// la sala que pidió, no la propia. La función lo autoriza por el renglón.
// La bitácora la anota esta función (D3 del núcleo portable). `target_id` es
// el PRODUCTO y no el renglón del pedido: es lo que el historial MIN/MAX de
// Productos usa para buscar los cambios de un producto puntual. Lo pasa quien
// llama en `contexto.erp_product_id`, junto con lo que sólo la pantalla sabe
// (nombre, sala, valores anteriores, pedido).
export function guardarMinMaxDesdePedido(pedidoItemId, min, max, contexto = {}) {
    const { erp_product_id: productId, ...resto } = contexto;
    return conBitacora(supabase.rpc('guardar_minmax_desde_pedido', {
        p_pedido_item_id: pedidoItemId, p_min: min, p_max: max,
    }), 'MINMAX_UPDATED_FROM_PEDIDO', String(productId ?? pedidoItemId), {
        field: 'min+max', ...resto, new_min: min, new_max: max,
    });
}

export function updateStockParamsBulk(erpProductIds, erpSucursalId, patch) {
    return supabase.from('product_stock_params').update(patch)
        .in('erp_product_id', erpProductIds).eq('erp_sucursal_id', erpSucursalId);
}

export function fetchStockParams(erpProductId, erpSucursalId, columns) {
    return supabase.from('product_stock_params').select(columns)
        .eq('erp_product_id', erpProductId).eq('erp_sucursal_id', erpSucursalId).single();
}

// Polling de bodega (reemplaza postgres_changes — ver comentario en el caller).
// Cursor keyset compuesto (updated_at, erp_product_id) — B-1: una publicación
// masiva escribe miles de filas con el MISMO timestamp (publish_stock_params usa
// un solo NOW() para todo el batch); un cursor gt(updated_at) simple avanza al
// último timestamp visto y se salta el resto de filas con ese mismo timestamp
// para siempre. El keyset + .limit() explícito hace que el próximo poll (5s)
// retome exactamente donde quedó, incluso bajo el cap de 1000 filas de PostgREST.
export function fetchStockParamsUpdates(erpSucursalId, sinceIso, sinceProductId = 0) {
    return supabase.from('product_stock_params')
        .select('erp_product_id, min_units, max_units, manual_min, manual_max, draft_status, draft_min, draft_max, updated_at')
        .eq('erp_sucursal_id', erpSucursalId)
        .or(`updated_at.gt.${sinceIso},and(updated_at.eq.${sinceIso},erp_product_id.gt.${sinceProductId})`)
        .order('updated_at', { ascending: true })
        .order('erp_product_id', { ascending: true })
        .limit(1000);
}

// ── TabSinMinMax.jsx (productos descartados de las sugerencias) ─────────────

// Los productos que la sala decidió no llevar crecen sin tope; pasadas las
// 1000 filas volvían a la lista de «vendidos sin Mín·Máx». En tandas, misma
// forma `{ data, error }` (2026-10-09).
export async function fetchMinMaxIgnored(erpSucursalId) {
    const data = await fetchAllRows(() => supabase.from('minmax_ignored').select('erp_product_id')
        .eq('erp_sucursal_id', erpSucursalId).order('erp_product_id'), { completo: true });
    return data == null ? { data: null, error: new Error('No se pudieron leer los productos ignorados.') } : { data, error: null };
}

export function upsertMinMaxIgnored(erpSucursalId, erpProductId) {
    return supabase.from('minmax_ignored').upsert(
        { erp_sucursal_id: erpSucursalId, erp_product_id: erpProductId },
        { onConflict: 'erp_sucursal_id,erp_product_id' }
    );
}

export function deleteMinMaxIgnored(erpSucursalId, erpProductId) {
    return supabase.from('minmax_ignored')
        .delete()
        .eq('erp_sucursal_id', erpSucursalId)
        .eq('erp_product_id', erpProductId);
}

// ── Config / empleado / historial ────────────────────────────────────────────

export function fetchStockConfig() {
    return supabase.from('stock_config').select('analysis_days,approaching_pct').eq('id', 1).single();
}

/** La ficha de una cuenta. El correo de la cuenta es el usuario más el dominio, no el correo personal. */
export function fetchEmployeeByEmail(email) {
    return supabase.from('employees').select('id,name,photo_url').eq('username', String(email).split('@')[0]).maybeSingle();
}

// El `id` va incluido desde el 2026-09-04: sin él `AvatarConEstado` no tiene a
// quién buscar y **el aro de estado no sale nunca** — una firma sin aro se ve
// exactamente igual que la de alguien presente, que es el silencio que esa
// categoría del gate existe para cerrar.
//
// `username` va por otra razón, medida el mismo día: la misma persona
// se nombra de TRES formas según de dónde salga la firma. `employees.name` dice
// «EDWIN ALEXANDER NUNEZ JOYA», `audit_logs.user_name` guardó «EDWIN NUÑEZ» —lo
// que se escribió ese día— y `product_stock_params.manual_por` guarda
// «edwin.nunez@farmalasa.app», que es `auth.email()`: el usuario más el dominio.
// Un índice por nombre falla en dos de las tres.
export function fetchEmployeesBasic() {
    return supabase.from('employees').select('id,name,username,photo_url');
}

// Por RPC y no leyendo `audit_logs`: el mismo motivo que en `branches.js`. El
// filtro —incluido el OR con MINMAX_ZERO_ALL_BRANCHES, que es un evento global
// sin sucursal— vive ahora del lado del servidor, junto con el permiso.
export function fetchAuditLogsForProduct(actions, erpProductId, erpSucursalId) {
    return supabase.rpc('audit_log_de_producto', {
        p_actions: actions,
        p_target_id: String(erpProductId),
        p_sucursal_id: erpSucursalId == null ? null : String(erpSucursalId),
    });
}

// ── MinMaxView.jsx (2 sitios) ─────────────────────────────────────────────────

export function fetchStockConfigFull() {
    return supabase.from('stock_config').select('*').eq('id', 1).maybeSingle();
}

// ── ConfigPanel.jsx (guardar configuración Min/Max) ─────────────────────────

// Es una fila sola, pero `cycle_days` y los `reorder_*_days` son el divisor y
// el multiplicador del MIN·MAX de TODO el catálogo: un cambio acá reescribe
// 18,364 filas a la vez. Sin registro, un producto cuyo mínimo se movió no
// tiene explicación ni autor — por eso se anota acá, al guardar (D3).
export function updateStockConfig(payload) {
    return conBitacora(supabase.from('stock_config').update(payload).eq('id', 1),
        'CAMBIAR_CONFIG_MINMAX', 'stock_config', payload);
}

export function fetchErpSucursalIdForBranchLocked(branchId) {
    return supabase.from('erp_sucursal_map').select('erp_sucursal_id').eq('branch_id', branchId).maybeSingle();
}

// ── ItemSections.jsx (1 de sus 2 sitios; el otro reutiliza updateStockParams) ─

/*
 * PAGINA porque su forma MULTIPLICA. Los dos `.in()` no van apareados: la base
 * devuelve el producto cartesiano —todos los productos × todas las sucursales
 * del pedido—, y de ahí el llamador usa sólo las combinaciones que existen. El
 * peor pedido real hoy pide 90 filas y usa 49 (medido 2026-08-17), pero con las
 * 7 salas bastan 150 productos para cruzar las 1000 y que PostgREST corte sin
 * avisar. El síntoma sería MIN y MAX en cero para los productos que quedaron
 * fuera, indistinguible de un producto sin parámetros.
 *
 * Desempate por `id`: `range()` corta por posición y sin orden total la base
 * puede repartir la misma fila en dos páginas.
 */
export async function fetchStockParamsForRevision(productIds, sucursalIds) {
    const data = await fetchAllRows(() => supabase.from('product_stock_params')
        .select('erp_product_id, erp_sucursal_id, units_sold_6m, daily_velocity, min_units, max_units, manual_min, manual_max, abc_class')
        .in('erp_product_id', productIds)
        .in('erp_sucursal_id', sucursalIds)
        .order('id', { ascending: true }));
    return { data };
}

/**
 * Los ajustes que puso una persona en una sucursal — quién, cuándo, por qué.
 *
 * Va en una consulta APARTE y no dentro de `get_stock_analysis` a propósito:
 * agregarle columnas a ese RPC obliga a recrearlo entero (cambia el tipo de
 * retorno), y es la consulta más pesada de la vista. Acá son pocas filas y las
 * cubre `idx_psp_manual_at`, el índice parcial que sólo indexa las ajustadas.
 *
 * `manual_at` y no `manual_motivo` es el filtro correcto: el motivo es opcional
 * —se pide sólo cuando alguien quiere que el cálculo lo respete— y un ajuste sin
 * motivo declarado sigue siendo un ajuste que no hay que pisar.
 *
 * `completo`: hay sucursales con más de 1000, y una lista corta parecería entera.
 */
export async function fetchAjustesManuales(erpSucursalId) {
    const data = await fetchAllRows(() => supabase.from('product_stock_params')
        .select('erp_product_id, manual_at, manual_por, manual_motivo, manual_nota, manual_cliente_unidades, manual_cliente_dias, ajuste_solicitud_id')
        .eq('erp_sucursal_id', erpSucursalId)
        .not('manual_at', 'is', null)
        .order('id', { ascending: true }), { completo: true });
    return { data };
}

// ── ExpandedPanel.jsx (2 sitios) ──────────────────────────────────────────────

export function fetchStockParamsHistory(erpProductId, erpSucursalId) {
    return supabase.from('product_stock_params_history')
        .select('captured_at, min_units, max_units, daily_velocity, velocity_30d, abc_class, demand_variability')
        .eq('erp_product_id', erpProductId)
        .eq('erp_sucursal_id', erpSucursalId)
        .order('captured_at', { ascending: false })
        // F2.2 — desempate obligatorio: hasta el 2026-07-29 el historial se
        // escribia por dos caminos (trigger con el valor viejo + INSERT de la
        // RPC con el nuevo) en la MISMA transaccion, asi que 13,198 pares
        // comparten captured_at al segundo. Sin `id DESC` el "antes" se podia
        // pintar como si fuera el estado posterior. Las filas nuevas ya vienen
        // de una sola fuente, pero las historicas siguen ahi.
        .order('id', { ascending: false })
        .limit(5);
}

export function fetchProductCostHistory(erpProductId) {
    return supabase.from('product_cost_history')
        .select('fecha, proveedor, precio_unitario, cantidad, lote, fecha_vencimiento')
        .eq('erp_product_id', erpProductId)
        .order('fecha', { ascending: false })
        .limit(6);
}

/**
 * Lo que está AGOTADO y sí vende, en una sala.
 *
 * Sale de `inventory_daily`, la foto diaria del inventario: un día en cero es
 * la AUSENCIA de la fila (la foto sólo guarda lo que hay), así que los días sin
 * existencia se cuentan restando los días fotografiados menos los días en que
 * el producto aparece. Por eso la respuesta trae `dias_foto`: con 21 días de
 * historia, «7 días sin existencia» significa otra cosa que con 180, y la
 * pantalla tiene que poder decirlo.
 *
 * Sólo lo que vendió en los últimos 90 días: un descontinuado también está en
 * cero, y mezclarlos convierte la lista en ruido que nadie mira.
 */
export async function fetchQuiebresSala(erpSucursalId, dias = 30) {
    const { data, error } = await supabase.rpc('get_quiebres_sala', {
        p_erp_sucursal_id: erpSucursalId,
        p_dias: dias,
    });
    if (error) return { data: null, error };
    const r = /** @type {{ filas?: any[] } & Record<string, any> | null} */ (data);
    return { data: { ...r, filas: r?.filas ?? [] }, error: null };
}

// ── Llamadas que vivían en las pantallas (F3 del núcleo portable) ──────────
// Reciben los parámetros de la función tal cual y devuelven `{ data, error }`.

/** El stock neto por sala de un lote de productos (`p_product_ids`, ≤1000). */
export const fetchStockNetoPorSala = (params) => supabase.rpc('get_sucursal_net_stock', params);

/** El proveedor principal de un lote de productos (`p_product_ids`, ≤1000). */
export const fetchProveedorPrincipal = (params) => supabase.rpc('get_top_supplier_per_product', params);

/** Existencias y ventas de un producto en cada sala (`p_erp_product_id`). */
export const fetchResumenDelProductoPorSala = (params) => supabase.rpc('get_product_branch_summary', params);

/** Los lotes de un producto que vencen pronto (`p_erp_product_id`). */
export const fetchLotesPorVencer = (params) => supabase.rpc('get_product_expiring_lots', params);

/** Las últimas ventas de un producto, en una sala o en todas. */
export const fetchUltimasVentasDelProducto = (params) => supabase.rpc('get_product_last_sales', params);

/** La política de vencimiento y devolución de un producto. */
export const fetchPoliticaDeVencimiento = (params) => supabase.rpc('get_product_vencimiento_policy', params);

// ── Las consultas de la pantalla de MIN·MAX (F3 del núcleo portable) ────────
// Vivían dentro de `useMinMaxData.js`. Reciben los parámetros tal cual.

/** El costo del inventario de una sala (`p_erp_sucursal_id`). */
export const fetchResumenDeCostoDelInventario = (params) => supabase.rpc('get_inventory_cost_summary', params);

/** Cuánto costaría el borrador de MIN·MAX de una sala (`p_erp_sucursal_id`). */
export const fetchCostoEstimadoDelBorrador = (params) => supabase.rpc('get_draft_cost_estimate', params);

/** El análisis de MIN·MAX de una sala, en JSON (sin el techo de 1000 filas). */
export const fetchAnalisisDeStock = (params) => supabase.rpc('get_stock_analysis_jsonb', params);

/** Recalcula el borrador de MIN·MAX de una sala. */
export const calcularMinMaxDeSala = (params) => supabase.rpc('calculate_stock_params', params);

/**
 * Recalcula el borrador de TODAS las salas, de a una (Bodega no: se arma sola
 * con la suma de las salas al publicar). Una sala que se niega —tiene
 * borradores sin revisar— o que falla no frena a las demás: se devuelve en su
 * lista para que quien llamó lo diga. `alAvanzar(i, total, id)` va antes de
 * cada sala.
 */
export async function calcularMinMaxDeTodasLasSalas(salas, alAvanzar) {
    let filas = 0;
    const saltadas = [];
    const fallidas = [];
    for (let i = 0; i < salas.length; i++) {
        const id = salas[i];
        alAvanzar?.(i + 1, salas.length, id);
        try {
            const { data: res, error } = await calcularMinMaxDeSala({ p_erp_sucursal_id: id });
            if (error) throw error;
            const r = /** @type {{ skipped?: boolean, reason?: string, rows?: number } | null} */ (res);
            // Sin ventas para calcular: no es una falla ni tiene nada que revisar.
            if (r?.reason === 'sin_ventas_propias') continue;
            if (r?.skipped) { saltadas.push(id); continue; }
            filas += r?.rows ?? 0;
        } catch {
            fallidas.push(id);
        }
    }
    return { filas, saltadas, fallidas };
}

/** Deja un producto en MIN·MAX cero en todas las salas. */
export const ponerEnCeroProductoEnTodasLasSalas = (params) => supabase.rpc('zero_out_product_all_branches', params);

/** Descarta el borrador de MIN·MAX de una sala; devuelve cuántos. */
export const descartarBorradoresDeMinMax = (params) => supabase.rpc('discard_stock_drafts', params);

/** Publica el borrador de MIN·MAX de una sala (o de algunos productos). */
export const publicarMinMax = (params) => supabase.rpc('publish_stock_params', params);

/**
 * ¿La sala ya tiene MIN·MAX publicado? Es lo que decide si un cambio va EN VIVO
 * o al borrador (`planDeGuardadoMinMax`). El portal lo deduce de la tabla de
 * la sala entera que ya tiene cargada; la ficha de un producto en la app no la
 * tiene, así que pregunta por una sola fila.
 */
export async function salaTieneMinMaxPublicado(erpSucursalId) {
    const { data, error } = await supabase.from('product_stock_params')
        .select('erp_product_id').eq('erp_sucursal_id', erpSucursalId).not('published_by', 'is', null).limit(1);
    if (error) return { publicado: null, error };
    return { publicado: (data ?? []).length > 0, error: null };
}

/**
 * Descartar el borrador de UNA fila: vuelve al número vigente y queda sin
 * borrador. Lo usan la tabla del portal y la revisión de la sala en la app.
 * Devuelve el par al que volvió, para pintarlo sin recargar.
 */
export async function descartarBorradorDeFila(row) {
    const min = row.effective_min ?? 0;
    const max = row.effective_max ?? 0;
    const { error } = await updateStockParams(row.erp_product_id, row._erp_sucursal_id,
        { draft_min: min, draft_max: max, draft_status: 'none', updated_at: new Date().toISOString() });
    return { min, max, error };
}
