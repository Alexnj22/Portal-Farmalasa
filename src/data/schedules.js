// Bloque 6.A — capa de datos, entidad "schedules" (cobertura entre
// sucursales + estadísticas de ventas por hora). Extraído de
// SchedulesView.jsx: 8 llamadas supabase.from(). 3 de los 8 sitios
// (employee_rosters) reutilizan fetchRostersForWeekByEmployees de
// data/requests.js y upsertWeeklyRoster/upsertBulkWeeklyRosters de
// data/system.js — mismos queries exactos, no se duplican.
import { supabase } from '../supabaseClient';
import { conBitacora } from './audit';
import { fetchAllRows } from '../utils/supabaseUtils';

// ── Horarios de la semana ────────────────────────────────────────────────────

/** Los horarios de UNA sala en UNA semana.
 *
 *  Antes esto era `select('*').eq('week_start_date', …)` sin filtro de
 *  sucursal: bajaba los horarios de las OCHO salas —con el `jsonb` completo de
 *  cada persona— para pintar una sola. Y el efecto que lo llamaba tenía la sala
 *  en sus dependencias, así que cambiar de sala volvía a bajar lo mismo. */
export function fetchHorariosDeLaSemana(weekStart, branchId) {
    return supabase.rpc('horarios_de_la_semana', {
        p_week_start: weekStart,
        p_branch_id: Number(branchId),
    });
}

/** Escribe UN día del horario. No toca el estado de publicación ni pisa los
 *  otros días — ver la migración `guardar_un_dia_no_despublica_la_semana`. */
export function guardarDiaDeHorario(employeeId, weekStart, dia, datos) {
    return supabase.rpc('guardar_dia_de_horario', {
        p_employee_id: employeeId,
        p_week_start: weekStart,
        p_dia: String(dia),
        p_datos: datos,
    });
}

/** Publica los horarios en borrador de una sala. Devuelve CUÁNTOS publicó, y es
 *  repetible: lo que ya estaba publicado no se toca. */
export function publicarHorariosDeSala(weekStart, branchId) {
    return supabase.rpc('publicar_horarios_de_sala', {
        p_week_start: weekStart,
        p_branch_id: Number(branchId),
    });
}

export function fetchScheduleCoverageAtBranch(branchId, weekStart) {
    return supabase.from('schedule_coverage')
        .select('*')
        .eq('coverage_branch_id', branchId)
        .eq('week_start_date', weekStart);
}

export function fetchScheduleCoverageFromBranch(employeeIds, weekStart) {
    return supabase.from('schedule_coverage')
        .select('employee_id, coverage_branch_id, day_of_week')
        .in('employee_id', employeeIds)
        .eq('week_start_date', weekStart);
}

// Las dos lecturas de abajo PAGINAN (2026-10-01): una sala abre ~13 horas al
// día, así que 90 días son más de 1000 filas y el historial completo de
// TabStaff, varias veces eso. Como selects a secas, PostgREST cortaba en 1000
// sin avisar y el análisis de cobertura promediaba con un pedazo. Devuelven
// `{ data, error }` como antes.
const conTodas = async (consulta) => {
    const data = await fetchAllRows(consulta);
    return data === null ? { data: [], error: new Error('No se pudieron leer las ventas por hora.') } : { data, error: null };
};

export function fetchBranchHourlySales(branchId, sinceDateStr) {
    return conTodas(() => supabase.from('branch_hourly_sales')
        .select('*')
        .eq('branch_id', branchId)
        .gte('sale_date', sinceDateStr)
        .order('sale_date', { ascending: true })
        .order('sale_hour', { ascending: true }));
}

// TabStaff.jsx — historial completo (sin filtro de fecha), columnas reducidas.
export function fetchBranchHourlySalesAll(branchId) {
    return conTodas(() => supabase.from('branch_hourly_sales')
        .select('sale_date, sale_hour, total_sales')
        .eq('branch_id', branchId)
        .order('sale_date', { ascending: true })
        .order('sale_hour', { ascending: true }));
}

// Una cobertura dice que alguien de otra sala trabaja acá esa semana. Quitarla
// o ponerla cambia dónde se espera a una persona, y de eso dependen la
// marcación y el reclamo de después. Por eso se anota, y lo anota la función
// que escribe (D3, 2026-09-28), no la pantalla. Sólo si entró.

/** Quitar la cobertura de una persona en una sala y semana → `QUITAR_COBERTURA`. */
export function deleteScheduleCoverage(employeeId, branchId, weekStart) {
    return conBitacora(supabase.from('schedule_coverage')
        .delete()
        .eq('employee_id', employeeId)
        .eq('coverage_branch_id', branchId)
        .eq('week_start_date', weekStart),
        'QUITAR_COBERTURA', String(employeeId), { sucursal_id: Number(branchId), semana: weekStart });
}

/** Guardar un día de cobertura → `GUARDAR_COBERTURA`. */
export function upsertScheduleCoverage(entry) {
    return conBitacora(supabase.from('schedule_coverage').upsert(entry, {
        onConflict: 'employee_id,coverage_branch_id,week_start_date,day_of_week',
    }), 'GUARDAR_COBERTURA', String(entry?.employee_id), {
        sucursal_id: entry?.coverage_branch_id ?? null, semana: entry?.week_start_date ?? null, dia: entry?.day_of_week ?? null,
    });
}

// Ingreso durante las vacaciones: el evento y el horario de ese día van juntos
// en la base. Las horas debidas las cuenta ella de lo marcado, y cancelar deshace todo.
export const autorizarIngresoEnVacaciones = (empleadoId, fecha, dia, motivo) =>
    supabase.rpc(/** @type {any} */ ('autorizar_ingreso_en_vacaciones'), { p_employee_id: empleadoId, p_fecha: fecha, p_dia: dia, p_motivo: motivo });
export const cancelarIngresoEnVacaciones = (eventoId, motivo) =>
    supabase.rpc(/** @type {any} */ ('cancelar_ingreso_en_vacaciones'), { p_evento: eventoId, p_motivo: motivo });
