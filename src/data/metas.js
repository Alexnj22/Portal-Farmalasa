import { supabase } from '../supabaseClient';
import { anotar } from './audit';
import { ordenarSucursales } from '../constants/erp';
import { fetchAllRows } from '../utils/supabaseUtils';
import { signPhotosDeep } from '../utils/storageFiles';

// Metas por sala (Fase 1 — docs/planes-cerrados/PLAN-METAS-2026-08-03.md). Los tres RPC
// devuelven pocas filas (6 salas × meses), así que no hay paginación que
// cuidar. La base es el total facturado (con IVA), la misma del corte del día.

export async function fetchMetasDashboard(yearMonth) {
    const { data, error } = await supabase.rpc('get_metas_dashboard', {
        p_year_month: yearMonth,
    });
    if (error) throw error;
    return data ?? [];
}

export async function fetchMetasHistorico() {
    const { data, error } = await supabase.rpc('get_metas_historico');
    if (error) throw error;
    return data ?? [];
}

// Los cambios de cada meta, con quién los hizo: la propuesta del sistema, la
// confirmación del supervisor, el ajuste o la aprobación del gerente. Es lo que
// deja ver a quien aprueba QUIÉN movió el número y cuánto. Pocas filas por mes
// (media docena de eventos por sala), y el `.in` es sobre `meta_id`, que se
// repite: por eso va con `fetchAllRows` y no confiado a que la entrada acote.
export async function fetchMetasCambios(metaIds) {
    if (!metaIds?.length) return [];
    const filas = await fetchAllRows(() => supabase
        .from('metas_historial')
        .select('id, meta_id, evento, estado_antes, estado_despues, monto_antes, monto_despues, actor, nota, created_at')
        .in('meta_id', metaIds)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }));
    // `fetchAllRows` devuelve null cuando falla la primera página: tratarlo
    // como lista vacía diría «nadie cambió nada», que es justo lo falso.
    if (filas == null) throw new Error('No se pudo leer el historial de cambios de las metas');
    return filas;
}

// Anota su propia entrada en la bitácora (D3, 2026-09-28): cualquier cliente
// que la llame la deja. `contexto` son los datos legibles; la acción es fija.
export async function guardarMetaManual({ branchId, yearMonth, monto, nota }, contexto = {}) {
    const { error } = await supabase.rpc('upsert_meta_manual', {
        p_branch_id: Number(branchId),
        p_year_month: yearMonth,
        p_monto: monto,
        p_nota: nota || null,
    });
    if (error) throw error;
    anotar('METAS_META_MANUAL', `${branchId}|${yearMonth}`, { monto, nota: nota || undefined, ...contexto });
}

// Una sola fila: umbrales del bono, el interruptor de bonificaciones y hasta
// cuándo vale (`bonificaciones_hasta_ym`: NULL = indefinido).
export async function fetchMetasConfig() {
    const { data, error } = await supabase.from('metas_config').select('*').limit(1).single();
    if (error) throw error;
    return data;
}

// ¿El bono estaba activo ESE mes? La regla —encendido + vigencia— vive en la
// base (`metas_bono_activo`) y no acá: la contestan también `get_meta_sala` y
// `get_bono_meta_sala`, y con una copia en JavaScript el día que cambie la
// regla el Inicio y el módulo dirían cosas distintas.
export async function fetchBonoActivo(ym) {
    const { data, error } = await supabase.rpc('metas_bono_activo', { p_year_month: ym });
    if (error) throw error;
    return !!data;
}

// Enciende o apaga el bono. `soloEsteMes` deja la vigencia en el mes en curso y
// el bono se apaga solo al cambiar de mes; sin él queda indefinido. El mes lo
// pone el servidor.
export async function setBonificaciones(activas, soloEsteMes) {
    const { data, error } = await supabase.rpc('set_bonificaciones_metas', {
        p_activas: !!activas,
        p_solo_este_mes: !!soloEsteMes,
    });
    if (error) throw error;
    anotar('METAS_BONO_INTERRUPTOR', 'metas_config', {
        bonificaciones_activas: data?.bonificaciones_activas,
        bonificaciones_hasta_ym: data?.bonificaciones_hasta_ym ?? null,
    });
    return data;
}

// ── Fase 2: el flujo de confirmación ─────────────────────────────────────────
// Las filas con su id y estado, directo de la tabla (SELECT para authenticated;
// las escrituras solo pasan por los RPC de abajo). Pocos meses → pocas filas.
export async function fetchMetasRows(yearMonths) {
    const { data, error } = await supabase
        .from('metas_sucursal')
        .select('id, branch_id, year_month, monto_meta, monto_base, monto_recuperacion, monto_propuesto, estado, nota, nota_devolucion, supervisor_at, gerente_at, autorizado_por, autorizado_nota')
        .in('year_month', yearMonths);
    if (error) throw error;
    // Sin un orden, la fila recién guardada vuelve de última y su tarjeta se mueve de lugar.
    return ordenarSucursales(data, (r) => r.branch_id);
}

// Anota su propia entrada en la bitácora (D3, 2026-09-28): cualquier cliente
// que la llame la deja. `contexto` son los datos legibles; la acción es fija.
// Sin propuestas nuevas no anota: no se escribió nada.
export async function generarPropuestas(contexto = {}) {
    const { data, error } = await supabase.rpc('generar_propuestas_metas_manual');
    if (error) throw error;
    if (data) anotar('METAS_GENERAR_PROPUESTAS', null, { creadas: data, ...contexto });
    return data ?? 0; // cuántas se crearon
}

// Anota su propia entrada en la bitácora (D3, 2026-09-28): cualquier cliente
// que la llame la deja. `contexto` son los datos legibles; la acción es fija.
export async function confirmarMeta({ id, monto, nota }, contexto = {}) {
    const { error } = await supabase.rpc('confirmar_meta_supervisor', {
        p_id: id,
        p_monto: monto ?? null,
        p_nota: nota || null,
    });
    if (error) throw error;
    anotar('METAS_CONFIRMAR', id, { monto, nota: nota || undefined, ...contexto });
}

// Confirma varias de una vez. Va en UNA transacción del lado del servidor: si
// alguna falla no quedan la mitad confirmadas.
export async function confirmarMetasLote(items, contexto = {}) {
    const { data, error } = await supabase.rpc('confirmar_metas_lote', { p_items: items });
    if (error) throw error;
    anotar('METAS_CONFIRMAR_LOTE', (items ?? []).map((i) => i.id).join(','), {
        cuantas: (items ?? []).length, ...contexto,
    });
    return data ?? 0;
}

// `monto` es opcional: si va, el gerente ajustó el número que había confirmado
// el supervisor, y el servidor le avisa a él. Si no, se aprueba tal cual.
export async function aprobarMeta({ id, monto = null }, contexto = {}) {
    const { error } = await supabase.rpc('aprobar_meta_gerente', {
        p_id: id, p_monto: monto,
    });
    if (error) throw error;
    anotar('METAS_APROBAR', id, { monto, ...contexto });
}

// De dónde sale la propuesta, pieza por pieza. Devuelve además el número
// RECALCULADO para que la pantalla lo compare contra el guardado: un desglose
// que no reproduce el monto de arriba explicaría otra cosa, y eso es peor que
// no explicar nada.
export async function explicarMetaPropuesta({ branchId, yearMonth }) {
    const { data, error } = await supabase.rpc('explicar_meta_propuesta', {
        p_branch_id: Number(branchId), p_year_month: yearMonth,
    });
    if (error) throw error;
    return data ?? null;
}

// El mismo desglose, pero de TODAS las salas de un mes y en una sola llamada.
// Cada elemento tiene la forma exacta del de arriba más `branch_id`, así que
// entra tal cual donde entraba aquél.
//
// Existe porque el contexto de la tarjeta de Confirmar —el promedio de los
// meses base y en cuánto viene cerrando el anterior— salía del histórico, que
// sólo tiene meses CERRADOS: la tarjeta de septiembre decía «Cerró jul» mientras
// la fórmula ya contaba agosto proyectado. Leyendo los dos del mismo objeto no
// se pueden contradecir, y de paso son 1 llamada en vez de 6.
export async function explicarMetasPropuestas(yearMonth) {
    const { data, error } = await supabase.rpc('explicar_metas_propuestas', {
        p_year_month: yearMonth,
    });
    if (error) throw error;
    // Sin permiso el RPC devuelve NULL; para el llamador es «no hay contexto»,
    // no una lista vacía que se lea como «esta sala no tiene meses base».
    return Array.isArray(data) ? data : [];
}

// Aprueba varias de una vez, en UNA transacción: si alguna falla no quedan la
// mitad oficiales. Igual que `confirmarMetasLote`, del otro lado del flujo.
export async function aprobarMetasLote(ids, contexto = {}) {
    const { data, error } = await supabase.rpc('aprobar_metas_lote', { p_ids: ids });
    if (error) throw error;
    anotar('METAS_APROBAR_LOTE', (ids ?? []).join(','), { cuantas: (ids ?? []).length, ...contexto });
    return data ?? 0;
}

// Lo mismo por el camino de la autorización verbal: se pregunta UNA vez quién
// autorizó y cómo, y se aplica a todas. Cada meta conserva su propio renglón en
// la bitácora y su propio aviso a quien autorizó.
export async function aprobarMetasPorAutorizacionLote({ ids, autorizoPor, nota }, contexto = {}) {
    const { data, error } = await supabase.rpc('aprobar_metas_por_autorizacion_lote', {
        p_ids: ids, p_autorizo: autorizoPor, p_nota: nota,
    });
    if (error) throw error;
    anotar('METAS_APROBAR_POR_AUTORIZACION_LOTE', (ids ?? []).join(','), {
        cuantas: (ids ?? []).length, autorizo_id: autorizoPor, nota, ...contexto,
    });
    return data ?? 0;
}

export async function devolverMeta({ id, nota }, contexto = {}) {
    const { error } = await supabase.rpc('devolver_meta_gerente', { p_id: id, p_nota: nota });
    if (error) throw error;
    anotar('METAS_DEVOLVER', id, { nota, ...contexto });
}

// Quiénes pueden figurar como autorizantes (gerentes activos). Va por RPC y no
// por un select a `employees`: quien registra la autorización no tiene por qué
// poder leer el expediente de nadie.
export async function fetchAutorizadores() {
    const { data, error } = await supabase.rpc('get_metas_autorizadores');
    if (error) throw error;
    return data || [];
}

// Deja la meta oficial asentando que el gerente autorizó de palabra. El servidor
// guarda las DOS personas: quien ejecutó y quien autorizó, y le avisa al segundo.
export async function aprobarMetaPorAutorizacion({ id, autorizoPor, nota, monto = null }, contexto = {}) {
    const { error } = await supabase.rpc('aprobar_meta_por_autorizacion', {
        p_id: id, p_autorizo: autorizoPor, p_nota: nota, p_monto: monto,
    });
    if (error) throw error;
    anotar('METAS_APROBAR_POR_AUTORIZACION', id, { monto, autorizo_id: autorizoPor, nota, ...contexto });
}

// ── Fase 3: la meta de UNA sala, para el widget del Inicio ───────────────────
// Devuelve una sola fila (o ninguna: sin permiso, sin sucursal asignada o
// Bodega). El mes lo decide el servidor —siempre el que está corriendo— y el
// scope también: con scope BRANCH el parámetro se ignora y manda su sala.
// ── Fase 4: el bono de meta, persona por persona ─────────────────────────────
// Un solo objeto JSON con la cabecera (bolsa, tramo, lo que se pierde) y el
// detalle de la sala. El mes lo manda el llamador; el scope lo impone el
// servidor igual que en el resto del módulo.
export async function fetchBonoMetaSala(branchId, yearMonth) {
    const { data, error } = await supabase.rpc('get_bono_meta_sala', {
        p_branch_id: Number(branchId),
        p_year_month: yearMonth,
    });
    if (error) throw error;
    return data ?? null;
}

// ── Gastos por recuperar ─────────────────────────────────────────────────────
// Un gasto se carga a una o varias salas y se suma a su meta convertido a venta
// por el margen de ganancia: $1,000 ÷ 0.25 = $4,000. El reparto en meses y el
// margen los resuelve el servidor — acá no se calcula nada.

export async function fetchMetasGastos() {
    const { data, error } = await supabase.rpc('get_metas_gastos');
    if (error) throw error;
    return data ?? [];
}

// El desglose mes × sala ANTES de guardar. Sale del mismo `metas_gasto_reparto`
// que usa el alta, así que la vista previa no puede divergir de lo que se
// guarda — que es exactamente cómo un día divergen dos cálculos gemelos.
export async function previewMetaGasto({ salas, ymInicio, meses }) {
    const { data, error } = await supabase.rpc('preview_metas_gasto', {
        p_salas: salas, p_ym_inicio: ymInicio, p_meses: meses,
    });
    if (error) throw error;
    return data ?? null;
}

// Anota su propia entrada en la bitácora (D3, 2026-09-28): cualquier cliente
// que la llame la deja. `contexto` son los datos legibles; la acción es fija.
export async function crearMetaGasto({ concepto, salas, ymInicio, meses, nota }, contexto = {}) {
    const { data, error } = await supabase.rpc('crear_metas_gasto', {
        p_concepto: concepto, p_salas: salas, p_ym_inicio: ymInicio,
        p_meses: meses, p_nota: nota || null,
    });
    if (error) throw error;
    anotar('METAS_GASTO_CREAR', data?.gasto_id ?? null, {
        concepto, meses, desde: ymInicio,
        ventaTotal: data?.venta_total, metasReabiertas: data?.metas_reabiertas, ...contexto,
    });
    return data;
}

// Anota su propia entrada en la bitácora (D3, 2026-09-28): cualquier cliente
// que la llame la deja. `contexto` son los datos legibles; la acción es fija.
export async function anularMetaGasto({ id, nota }, contexto = {}) {
    const { data, error } = await supabase.rpc('anular_metas_gasto', { p_id: id, p_nota: nota });
    if (error) throw error;
    anotar('METAS_GASTO_ANULAR', id, { nota, cuotasAnuladas: data?.cuotas_anuladas, ...contexto });
    return data;
}

// ── El mes en curso: día a día y quién vende ─────────────────────────────────
// Un solo objeto con la meta, la proyección, la venta de cada día y los
// vendedores con su ticket promedio y sus días. `null` en branchId = todas las
// salas juntas, y el servidor lo ignora si el alcance es de una sola.
export async function fetchMesEnCurso(branchId = null) {
    const { data, error } = await supabase.rpc('get_metas_mes_en_curso', {
        p_branch_id: branchId != null ? Number(branchId) : null,
    });
    if (error) throw error;
    return data ?? null;
}

/**
 * «Cómo va hoy» del kiosco: venta por hora de hoy, la típica, la de la semana
 * pasada, el mes, los 5 que más venden y lo que más sale. Todo como parte de
 * la base del día; los montos sólo llegan a quien tiene la vista completa (lo
 * decide la base). Mismos permisos que `get_meta_sala`. Lanza si falla.
 */
export async function fetchComoVaLaSalaHoy(branchId) {
    const { data, error } = await supabase.rpc('como_va_la_sala_hoy', { p_branch_id: Number(branchId) });
    if (error) throw error;
    const dia = /** @type {{ base_tipo?: string | null, vendedores?: any[] } & Record<string, any>} */ (data ?? { base_tipo: null });
    await signPhotosDeep(dia.vendedores ?? []);
    return dia;
}

/**
 * «Para vender» del kiosco: lo que deja más utilidad (y se vende), las
 * promociones vigentes y lo que vence pronto en la sucursal. El % de margen
 * sólo llega con la vista completa. Lanza si falla.
 */
export async function fetchParaVenderEnLaSala(branchId) {
    const { data, error } = await supabase.rpc('para_vender_en_la_sala', { p_branch_id: Number(branchId) });
    if (error) throw error;
    return data ?? { utilidad: [], promociones: [], vence: [], vence_total: 0 };
}

export async function fetchMetaSala(branchId = null) {
    const { data, error } = await supabase.rpc('get_meta_sala', {
        p_branch_id: branchId != null ? Number(branchId) : null,
    });
    if (error) throw error;
    return data?.[0] ?? null;
}

// ── El pago semestral del bono ───────────────────────────────────────────────
// docs/planes-cerrados/PLAN-BONOS-DOS-CALENDARIOS-2026-09-22.md. El bono de meta se paga dos
// veces al año y es la SUMA del de cada mes. Toda la cuenta vive en la base: los
// meses cerrados salen de la foto que toma el cierre del día 5, y el que sigue
// abierto se calcula en vivo y viene marcado `provisional`.
export async function fetchBonoSemestral(semestre) {
    const { data, error } = await supabase.rpc('get_bono_semestral', { p_semestre: semestre });
    if (error) throw error;
    return data ?? null;
}

// Quien ya no trabaja: gerencia decide si cobra lo acumulado, con motivo.
// Anota su propia entrada en la bitácora (D3, 2026-09-28): cualquier cliente
// que la llame la deja. `contexto` son los datos legibles; la acción es fija.
export async function decidirBonoSemestral({ semestre, employeeId, pagar, motivo }) {
    const { data, error } = await supabase.rpc('decidir_bono_semestral', {
        p_semestre: semestre,
        p_employee_id: employeeId,
        p_pagar: !!pagar,
        p_motivo: motivo,
    });
    if (error) throw error;
    anotar('METAS_BONO_SEMESTRE_DECISION', 'bono_semestre', {
        semestre, employee_id: employeeId, pagar, motivo,
    });
    return data ?? null;
}

// Aprobar CONGELA la hoja; reabrir (`aprobar = false`) exige el motivo.
// Anota su propia entrada en la bitácora (D3, 2026-09-28): cualquier cliente
// que la llame la deja. `contexto` son los datos legibles; la acción es fija.
export async function aprobarBonoSemestral(semestre, aprobar = true, nota = null, contexto = {}) {
    const { data, error } = await supabase.rpc('aprobar_bono_semestral', {
        p_semestre: semestre,
        p_aprobar: !!aprobar,
        p_nota: nota || null,
    });
    if (error) throw error;
    anotar(aprobar ? 'METAS_BONO_SEMESTRE_APROBAR' : 'METAS_BONO_SEMESTRE_REABRIR', 'bono_semestre',
        aprobar ? { semestre, ...contexto } : { semestre, motivo: nota, ...contexto });
    return data ?? null;
}
