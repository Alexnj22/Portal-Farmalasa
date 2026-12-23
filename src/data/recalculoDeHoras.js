// Recalcular al momento las horas del día que se acaba de corregir. Archivo
// aparte porque lo usa el store: `attendanceAudit.js` arrastraría la auditoría
// entera al arranque.
import { supabase } from '../supabaseClient';
import { diaSV, relojSV, sumarDias } from '../utils/fecha';

/**
 * Vuelve a calcular, al momento, las horas de un día de estas personas
 * (2026-12-23). Nunca lanza: la corrección ya quedó guardada y, si esto falla,
 * la madrugada la recoge. Contesta:
 *   'al_dia'     las horas ya son las nuevas
 *   'abierto'    el día no ha terminado: se calcula en la madrugada
 *   'madrugada'  no se pudo ahora
 */
export async function recalcularHorasDelDia(employeeIds, dia) {
    const ids = [...new Set((Array.isArray(employeeIds) ? employeeIds : [employeeIds]).filter(Boolean).map(String))];
    if (!ids.length || !dia) return 'madrugada';
    try {
        const { data, error } = await supabase.functions.invoke('consolidate-timesheets', {
            body: { work_date: dia, employee_ids: ids }, timeout: 20000,
        });
        if (error || !data?.ok) {
            console.error('No se pudieron recalcular las horas:', error?.message ?? data?.error);
            return 'madrugada';
        }
        return data.abierto || data.antes_del_arranque ? 'abierto' : 'al_dia';
    } catch (e) {
        console.error('No se pudieron recalcular las horas:', e?.message ?? e);
        return 'madrugada';
    }
}

/**
 * Los días que cambia tocar una marca: el suyo y, si es antes de las 8 a. m.,
 * también el anterior (puede ser la salida del turno de la noche).
 */
export function diasDeLaMarca(timestamp) {
    const d = new Date(timestamp);
    if (Number.isNaN(d.getTime())) return [];
    const dia = diaSV(d.getTime());
    return relojSV(d.getTime()).getUTCHours() < 8 ? [sumarDias(dia, -1), dia] : [dia];
}

/** Recalcula los días que tocan estas marcas. Contesta lo peor que haya pasado. */
export async function recalcularPorMarcas(employeeId, ...timestamps) {
    const dias = [...new Set(timestamps.filter(Boolean).flatMap(diasDeLaMarca))].sort();
    const r = await Promise.all(dias.map((d) => recalcularHorasDelDia([employeeId], d)));
    return r.includes('madrugada') ? 'madrugada' : r.includes('al_dia') ? 'al_dia' : 'abierto';
}

/** Lo que se le dice a quien corrigió. */
export const TEXTO_DE_HORAS = {
    al_dia: 'Las horas de ese día ya están al día.',
    abierto: 'Las horas de ese día se calculan en la madrugada.',
    madrugada: 'La marca quedó guardada. Las horas se actualizan en la madrugada.',
};

/** Los días sin equipo para marcar que nadie ha decidido. */
export const faltaDecidirElDia = (t) => !!t.sin_marcador && !t.dia_decision && t.status === 'INCOMPLETE';

/** `id` es lo que guarda la base. */
export const DECISIONES_DEL_DIA = [{ id: 'TRABAJO', label: 'Trabajó' }, { id: 'FALTO', label: 'Faltó' }];

/**
 * «Trabajó» o «Faltó» en días sin equipo para marcar, uno o varios. Guarda la
 * decisión (la base pide permiso y anota quién) y calcula las horas otra vez,
 * una vez por fecha. `texto` dice cómo quedaron.
 */
export async function decidirDiasSinMarca(dias, decision) {
    const { error } = await supabase.rpc('decidir_dias_sin_marca', { p_ids: dias.map((d) => d.id), p_decision: decision });
    if (error) return { error, texto: null };
    const porFecha = new Map();
    for (const d of dias) {
        const f = String(d.work_date).slice(0, 10);
        porFecha.set(f, [...(porFecha.get(f) || []), d.employee_id]);
    }
    const r = await Promise.all([...porFecha].map(([f, ids]) => recalcularHorasDelDia(ids, f)));
    const queda = decision === 'TRABAJO' ? 'Cuentan las horas de su turno.' : 'Cuenta como ausencia sin justificar.';
    return { error: null, texto: r.every((x) => x === 'al_dia') ? queda : `${queda} Se actualiza en la madrugada.` };
}
