// Bloque 6.A — capa de datos, entidad "payroll" (planilla, banco de
// horas extra). Extraído de payrollSlice.js: 14 llamadas supabase.from().
import { supabase } from '../supabaseClient';
import { fetchAllRows } from '../utils/supabaseUtils';
import { sumarDias } from '../utils/fecha';

// ── Períodos ─────────────────────────────────────────────────────────────────

export function fetchPayrollPeriods() {
    return supabase.from('payroll_periods').select('*').order('start_date', { ascending: false });
}

export function insertPayrollPeriod(payload) {
    return supabase.from('payroll_periods').insert([payload]).select().single();
}

// Con `.select()`: sin permiso el RLS deja el UPDATE en cero filas SIN error, y
// la pantalla decía «aprobada» de una planilla que seguía en borrador.
export async function updatePayrollPeriod(periodId, patch) {
    const { data, error } = await supabase.from('payroll_periods').update(patch).eq('id', periodId).select('id');
    if (error) return { error };
    return { error: data?.length ? null : Object.assign(new Error('No se guardó: falta el permiso de editar la planilla.'), { userFacing: true }) };
}

// ── Entradas de planilla ─────────────────────────────────────────────────────

export function fetchPayrollEntriesByPeriod(periodId) {
    return supabase.from('payroll_entries').select('*').eq('period_id', periodId).order('created_at', { ascending: true });
}

// Con `employeeIds` borra sólo los renglones de esas personas. Generar la
// planilla filtrada por sucursal borraba los PENDING de TODA la red y
// reinsertaba sólo los de esa sucursal (auditoría 2026-10-21).
export function deletePendingPayrollEntries(periodId, employeeIds = null) {
    let q = supabase.from('payroll_entries').delete().eq('period_id', periodId).eq('status', 'PENDING');
    if (employeeIds) q = q.in('employee_id', employeeIds);
    return q;
}

// Quiénes ya tienen un renglón que NO se regenera (EDITED u otro estado): el
// insert de la regeneración los saltea, o choca con UNIQUE (period_id,
// employee_id) y falla entero. Un renglón por persona: muy por debajo de 1000.
export function fetchPayrollEntriesNoRegenerables(periodId) {
    return supabase.from('payroll_entries')
        .select('*')
        .eq('period_id', periodId)
        .neq('status', 'PENDING')
        .order('employee_id')
        .range(0, 1999);
}

export function insertPayrollEntries(rows) {
    return supabase.from('payroll_entries').insert(rows);
}

export function updatePayrollEntry(entryId, patch) {
    return supabase.from('payroll_entries').update(patch).eq('id', entryId);
}

// ── Insumos para generar planilla (timesheets, anticipos, vacaciones) ──────

// Paginadas (auditoría 2026-10-21): una quincena de la red son ~50 personas ×
// 16 días = ~800 timesheets, al borde del techo de 1000 que corta en silencio.
// Con `completo: true` una página que falla da error, no una planilla a medias.
async function todasOError(armar) {
    const filas = await fetchAllRows(armar, { completo: true });
    return filas ? { data: filas, error: null } : { data: null, error: new Error('la lectura quedó incompleta') };
}

export function fetchTimesheetsForPeriod(startDate, endDate) {
    return todasOError(() => supabase.from('timesheets')
        .select('id, employee_id, status, is_absent, absence_type, work_date, regular_hours, nocturnal_hours, nocturnal_overtime_hours, overtime_hours, late_minutes, is_holiday_worked, is_rest_day_worked, extra_decision, extra_sin_autorizar_horas, extra_sin_autorizar_nocturna_horas, extra_autorizada_por, extra_autorizacion_th, sin_marcador, dia_decision')
        .gte('work_date', startDate)
        .lte('work_date', endDate)
        .order('work_date').order('id'));
}

// Los CANDIDATOS a descontarse en la quincena: el día exacto de aprobación se
// decide en `anticiposDeLaQuincena` (núcleo), que lo lee de `approvals`. Acá
// sólo se acota sin perder ninguno: la aprobación pasa después de pedirlo
// (`created_at` ≤ fin) y `updated_at` nunca queda antes de la aprobación
// (`updated_at` ≥ inicio, ver abajo). Bordes con el huso de El Salvador: sin huso se leen
// en UTC (auditoría 2026-10-21, H5).
//
// Con los REZAGADOS (aprobados en una quincena ya cerrada sin descontarse) la
// ventana mira 90 días hacia atrás; `anticiposDeLaQuincena` decide cuáles pasan.
export function fetchApprovedAdvances(startDate, endDate) {
    return todasOError(() => supabase.from('approval_requests')
        .select('id, employee_id, status, metadata, approvals, updated_at')
        .eq('type', 'ADVANCE')
        .eq('status', 'APPROVED')
        .lte('created_at', `${endDate}T23:59:59.999-06:00`)
        .gte('updated_at', `${sumarDias(startDate, -90)}T00:00:00-06:00`)
        .order('created_at').order('id'));
}

// ── Incapacidades y bajas que tocan la quincena (2026-10-22) ────────────────
// La incapacidad más larga es la de maternidad (112 días, Art. 309): 200 días
// hacia atrás alcanzan para ver una que empezó antes y sigue en la quincena.
// Paginadas: `type` se repite, acotar por tipo no acota la respuesta.

/** Novedades DISABILITY, SUSPENSION y TERMINATION del legajo que pueden caer en la quincena. */
export function fetchNovedadesParaPlanilla(startDate, endDate) {
    return todasOError(() => supabase.from('employee_events')
        .select('id, employee_id, type, date, metadata')
        .in('type', ['DISABILITY', 'SUSPENSION', 'TERMINATION'])
        .gte('date', sumarDias(startDate, -200))
        .lte('date', endDate)
        .order('date').order('id'));
}

/**
 * Solicitudes de incapacidad aprobadas o todavía sin decisión cuyos DÍAS se
 * cruzan con la quincena.
 *
 * Por una función de la base (prueba en vivo, 2026-10-22) y no por un select:
 *  · el select pasaba por el RLS de SOLICITUDES — con alcance de sala, quien
 *    genera la planilla no veía las incapacidades de otra sala y esos días se
 *    trataban como faltas, sin aviso. La función decide con el permiso de
 *    PLANILLA (`payroll` can_edit).
 *  · filtraba por `created_at <= fin de quincena`: una incapacidad presentada
 *    el 17 por días del 10 al 14 quedaba fuera. La función filtra por el rango
 *    de días de la incapacidad.
 * Devuelve `json` (una sola fila): no cae bajo el techo de las 1000.
 */
export async function fetchSolicitudesDeIncapacidad(startDate, endDate) {
    const { data, error } = await supabase.rpc('planilla_incapacidades_de_quincena', {
        p_desde: startDate,
        p_hasta: endDate,
    });
    // Sin caída a la lectura vieja: daba otro número con otro permiso, que es
    // justo el defecto. La migración va ANTES que este código (CLAUDE.md).
    if (error) return { data: null, error };
    return { data: Array.isArray(data) ? data : [], error: null };
}

/**
 * Renglones del período con días que esperan a Talento Humano (incapacidad sin
 * validar o suspensión sin decidir el descuento). Aprobar la planilla se frena
 * mientras haya alguno. Un renglón por persona: muy por debajo de 1000.
 */
export function fetchRenglonesPendientesDeTH(periodId) {
    return supabase.from('payroll_entries')
        .select('employee_id, incapacidad_pendiente_dias, suspension_pendiente_dias, extras_por_decidir_horas, descanso_por_decidir_semanas')
        .eq('period_id', periodId)
        .or('incapacidad_pendiente_dias.gt.0,suspension_pendiente_dias.gt.0,extras_por_decidir_horas.gt.0,descanso_por_decidir_semanas.gt.0')
        .order('employee_id')
        .range(0, 1999);
}

/** Refresca sólo las marcas de «pendiente de Talento Humano» de un renglón editado. */
export function updatePendientesDeTH(periodId, employeeId, { incapacidad, suspension, extras = 0, descanso = 0 }, patch = {}) {
    return supabase.from('payroll_entries')
        .update({
            incapacidad_pendiente_dias: incapacidad, suspension_pendiente_dias: suspension,
            extras_por_decidir_horas: extras, descanso_por_decidir_semanas: descanso,
            ...patch,
            // Se miró de nuevo con las horas de hoy: el freno de la base compara
            // esta fecha con la del último cambio de asistencia.
            updated_at: new Date().toISOString(),
        })
        .eq('period_id', periodId).eq('employee_id', employeeId);
}

// ── Ajustes de quincenas ya pagadas (2026-12-23) ────────────────────────────
// Un día que cambió después de pagado (`registrar_ajuste_de_dia` en la base):
// el monto ya viene calculado contra lo que se pagó.

/** Los que todavía no entraron en ninguna planilla. */
export function fetchAjustesPendientes() {
    return todasOError(() => supabase.from('planilla_ajustes')
        .select('id, employee_id, work_date, tipo, motivo, antes, despues, monto_sujeto, monto_no_sujeto, banco_diurnas, banco_nocturnas, falta, created_at')
        .eq('estado', 'PENDIENTE')
        .order('work_date').order('id'));
}

/** `que`: PAGO, BANCO, APLICAR, NO_APLICAR o LIQUIDADO. Anota en la bitácora la base. */
export function decidirAjustes(ids, que, nota = null) {
    return supabase.rpc('decidir_ajustes_de_planilla', { p_ids: ids, p_que: que, p_nota: nota });
}

// ── Anticipos ya descontados (una sola vez por anticipo) ────────────────────
// `anticipos_en_planilla` guarda en qué período entró cada anticipo; su UNIQUE
// sobre `request_id` es el freno real contra descontarlo dos veces.

/** En qué período se descontó cada una de estas solicitudes. */
export async function fetchAnticiposYaDescontados(requestIds) {
    const ids = [...new Set((requestIds || []).map(String))];
    if (!ids.length) return { data: [], error: null };
    const tandas = [];
    for (let i = 0; i < ids.length; i += 200) tandas.push(ids.slice(i, i + 200));
    // request_id es UNIQUE: cada id trae a lo sumo una fila, la tanda acota la respuesta.
    const res = await Promise.all(tandas.map(t => supabase.from('anticipos_en_planilla')
        .select('request_id, period_id').in('request_id', t)));
    const err = res.find(r => r.error)?.error;
    if (err) return { data: null, error: err };
    return { data: res.flatMap(r => r.data || []), error: null };
}

/** Suelta los anticipos que este período ligó a estas personas (al regenerar sus renglones). */
export function deleteAnticiposDelPeriodo(periodId, employeeIds) {
    return supabase.from('anticipos_en_planilla').delete()
        .eq('period_id', periodId).in('employee_id', employeeIds);
}

export function insertAnticiposEnPlanilla(rows) {
    return supabase.from('anticipos_en_planilla').insert(rows);
}

export function fetchVacationPlansOverlapping(periodEndDate, periodStartDate) {
    return supabase.from('vacation_plans')
        .select('employee_id, start_date, end_date')
        .in('status', ['CONFIRMED', 'APPROVED', 'TAKEN'])
        .lte('start_date', periodEndDate)
        .gte('end_date', periodStartDate);
}

// ── Banco de horas extra ─────────────────────────────────────────────────────

// select incluye subtype (usado por FormEditPayrollEntry.jsx para separar
// diurno/nocturno) — payrollSlice.js solo lee hours/type, columna extra inerte.
export function fetchOvertimeBankRows(employeeId) {
    return supabase.from('overtime_bank').select('hours, type, subtype').eq('employee_id', employeeId);
}

// ── PayrollView.jsx (aviso de timesheets sin aprobar en el período activo) ──

export function fetchUnapprovedTimesheetsCount(startDate, endDate) {
    return supabase.from('timesheets')
        .select('id', { count: 'exact', head: true })
        .gte('work_date', startDate)
        .lte('work_date', endDate)
        .neq('status', 'APPROVED');
}

// Con `employeeIds`, sólo el banco de esas personas (ver deletePendingPayrollEntries).
export function deleteEarnedOvertimeBank(periodId, employeeIds = null) {
    let q = supabase.from('overtime_bank').delete().eq('period_id', periodId).eq('type', 'EARNED');
    if (employeeIds) q = q.in('employee_id', employeeIds);
    return q;
}

export function insertOvertimeBank(rowOrRows) {
    return supabase.from('overtime_bank').insert(rowOrRows);
}

// ── Lo que decide Talento Humano (reglas de pago, 2026-11-23) ────────────────

// Las semanas en que se propuso perder el pago del descanso y lo que se
// decidió (RIT Arts. 25 y 26). Una fila por persona y semana.
export function fetchDecisionesDeDescanso(desdeLunes, hastaLunes) {
    return todasOError(() => supabase.from('descanso_semanal_decisiones')
        .select('employee_id, semana, decision, motivo, minutos_tarde, nota, decidido_por, updated_at')
        .gte('semana', desdeLunes)
        .lte('semana', hastaLunes)
        .order('semana').order('id'));
}

// Horas de más de uno o varios días: PAGO o BANCO (CT Art. 169/170). La firma
// la pone la base (`auth_employee_id()`), no el navegador.
export function decidirHorasExtra(ids, decision) {
    return supabase.rpc('decidir_horas_extra', { p_ids: ids, p_decision: decision });
}

/** Talento Humano autoriza horas ya trabajadas. La base pide el motivo, anota y no deja autorizar las propias. */
export function autorizarHorasExtra(ids, motivo) {
    return supabase.rpc('autorizar_horas_extra', { p_ids: ids, p_motivo: motivo });
}

export function decidirDescansoSemanal({ employeeId, semana, decision, motivo, minutosTarde = 0, nota = null }) {
    return supabase.rpc('decidir_descanso_semanal', {
        p_employee_id: employeeId, p_semana: semana, p_decision: decision,
        p_motivo: motivo, p_minutos_tarde: minutosTarde, p_nota: nota,
    });
}

