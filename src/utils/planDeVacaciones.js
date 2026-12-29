/**
 * El plan de vacaciones del año: cuántos días cuenta un período, cuántos lleva
 * usados cada persona y la lista de planes filtrada y en orden. Vivía dentro de
 * `views/VacationPlanView.jsx`; se mudó el 2026-10-02 para que la app del
 * teléfono cuente con la MISMA regla.
 */
import { smartFilter } from './searchUtils';
import { diasEntre, sumarDias } from './fecha';
import { motivoSinPrestacion } from './contrato';
import { ordenDeSala } from '../constants/erp';

/**
 * Los días de vacación de un período. Un extremo con HORA no es un día de
 * vacación: si el día de inicio tiene hora, esa mañana se trabajó y no cuenta;
 * lo mismo el de fin. Del 5 al 21 con las dos horas puestas son 15, no 17.
 */
export function diasDeVacacion(inicio, fin, horaInicio, horaFin) {
    if (!inicio || !fin || fin < inicio) return 0;
    return Math.max(0, diasEntre(inicio, fin) + 1 - (horaInicio ? 1 : 0) - (horaFin ? 1 : 0));
}

/** Por qué no entra en el plan de vacaciones, o `null` si entra (usuario, 2026-12-23). */
export const motivoSinVacaciones = (empleado) => motivoSinPrestacion(empleado, 'vacaciones');

/** Rótulo de cada estado de un plan. */
export const ESTADO_PLAN = {
    DRAFT: 'Borrador', PRE_APPROVED: 'Pre-aprobado',
    PLANNED: 'Planificado', CONFIRMED: 'Confirmado', TAKEN: 'Tomado', CANCELLED: 'Cancelado',
};

/** Los días usados por persona en el año: sólo lo aprobado, confirmado o tomado. */
export function diasUsadosPorPersona(planes, anio) {
    const m = new Map();
    for (const p of planes || []) {
        if (p.year !== anio || !['APPROVED', 'CONFIRMED', 'TAKEN'].includes(p.status)) continue;
        const k = String(p.employee_id);
        m.set(k, (m.get(k) || 0) + (p.days || 0));
    }
    return m;
}

/** Los planes por estado y búsqueda, ordenados por sala, cargo y fecha de inicio. */
export function planesVisibles(planes, { estado = 'ALL', busqueda = '' } = {}) {
    const porEstado = (planes || []).filter((p) => estado === 'ALL' || p.status === estado);
    const orden = (a, b) => ordenDeSala(a.branch) - ordenDeSala(b.branch)
        || (a.employee?.role || a.employee?.position || '').localeCompare(b.employee?.role || b.employee?.position || '')
        || String(a.start_date).localeCompare(String(b.start_date));
    if (!String(busqueda).trim()) return { planes: porEstado.slice().sort(orden), aproximado: false };
    const { results, isFuzzy } = smartFilter(busqueda, porEstado, (p) => [p.employee?.name, p.branch?.name]);
    return { planes: results.slice().sort(orden), aproximado: isFuzzy };
}

/**
 * Si una persona puede tomar vacaciones hoy y en qué ventana — lo que pinta el
 * aviso de elegibilidad al asignar un plan (portal y app). Un año cumplido
 * da derecho (Art. 177 CT); la ventana válida va del último aniversario a
 * tres meses después; a partir de los 9 meses se puede asignar por
 * adelantado. Fechas como 'AAAA-MM-DD'; `hoy` en hora de El Salvador.
 *
 * `tono`: 'ok' (dentro de ventana), 'cuidado' (fuera de ventana),
 * 'adelanto' (asignación anticipada) o 'no' (no elegible).
 */
export function elegibilidadDeVacaciones(fechaIngreso, hoy) {
    if (!fechaIngreso || !hoy) return null;
    const aFecha = (s) => { const [a, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(Date.UTC(a, m - 1, d)); };
    const aTexto = (d) => d.toISOString().slice(0, 10);
    const ingreso = aFecha(fechaIngreso), ahora = aFecha(hoy);
    const ms = ahora.getTime() - ingreso.getTime();
    const anios = ms / (1000 * 60 * 60 * 24 * 365.25);
    const meses = Math.floor(ms / (1000 * 60 * 60 * 24 * 30.44));
    const elegible = anios >= 1;
    const cerca = !elegible && meses >= 9;
    const proximo = new Date(Date.UTC(ahora.getUTCFullYear(), ingreso.getUTCMonth(), ingreso.getUTCDate()));
    if (proximo < ahora) proximo.setUTCFullYear(ahora.getUTCFullYear() + 1);
    const ultimo = new Date(proximo); ultimo.setUTCFullYear(ultimo.getUTCFullYear() - 1);
    const finVentana = new Date(ultimo); finVentana.setUTCMonth(finVentana.getUTCMonth() + 3);
    const enVentana = elegible && ahora >= ultimo && ahora <= finVentana;
    const tono = elegible ? (enVentana ? 'ok' : 'cuidado') : (cerca ? 'adelanto' : 'no');
    const ROTULO = { ok: 'Dentro de ventana válida', cuidado: 'Fuera de ventana óptima', adelanto: 'Asignación anticipada', no: 'No elegible' };
    return {
        isEligible: elegible, isNearEligible: cerca, inWindow: enVentana,
        yearsWorked: Math.floor(anios * 10) / 10, monthsWorked: meses,
        nextAnniversary: aTexto(proximo), lastAnniversary: aTexto(ultimo), windowEnd: aTexto(finVentana),
        tono, rotulo: ROTULO[tono],
    };
}

// Un día `YYYY-MM-DD` armado en UTC: con `new Date(y, m, d)` la cuenta
// dependía del huso de la computadora de quien asignaba.
const diaUTC = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

/**
 * La ventana del Art. 182 en la que se puede asignar un período que empieza
 * en `inicio`: desde el aniversario de ingreso hasta `meses` después.
 *
 * El aniversario es el ÚLTIMO que ya llegó respecto de `inicio`, no el del año
 * de `inicio`. Con el del año, una ventana que cruza el fin de año se
 * rechazaba: ingreso 10-nov, vacaciones el 15-ene → aniversario 10-nov de ese
 * mismo año, todavía no llegado → «fuera de ventana», cuando la real (10-nov a
 * 10-mar) lo permite (auditoría 2026-10-21).
 *
 * @returns {{ dentro: boolean, desde: string, hasta: string } | null}
 */
export function ventanaDeVacaciones(fechaIngreso, inicio, meses) {
    const ing = String(fechaIngreso || '').slice(0, 10);
    const ini = String(inicio || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ing) || !/^\d{4}-\d{2}-\d{2}$/.test(ini)) return null;
    const [, mI, dI] = ing.split('-').map(Number);
    const anio = Number(ini.slice(0, 4));
    let desde = diaUTC(anio, mI - 1, dI);
    if (ini < desde) desde = diaUTC(anio - 1, mI - 1, dI);
    const [yD, mD, dD] = desde.split('-').map(Number);
    const hasta = diaUTC(yD, mD - 1 + meses, dD);
    return { dentro: ini >= desde && ini <= hasta, desde, hasta };
}

/** Cómo le dice la pantalla a la propia persona el estado de sus vacaciones. */
export const ESTADO_PARA_LA_PERSONA = { PRE_APPROVED: 'Por confirmar', PLANNED: 'Por confirmar', CONFIRMED: 'Confirmadas' };

/**
 * Las vacaciones propias que vienen o están en curso, de la más cercana en
 * adelante, con el cambio que espera respuesta. `sePuedeCambiar`: todavía no
 * empiezan y no hay otro cambio pedido (la base exige lo mismo).
 */
export function misVacaciones(planes, solicitudes, hoy) {
    return (planes || [])
        .filter((p) => ESTADO_PARA_LA_PERSONA[p.status] && p.end_date >= hoy)
        .map((p) => {
            const cambio = (solicitudes || []).find((r) => r.type === 'VACATION_CHANGE' && r.status === 'PENDING'
                && r.metadata?.vacation_plan_id === p.id) ?? null;
            return { ...p, cambio, sePuedeCambiar: !cambio && p.start_date > hoy };
        })
        .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));
}

/** El último día si las mismas vacaciones empiezan en `inicio`: días completos. */
export const finDeLasMismas = (plan, inicio) => (inicio ? sumarDias(inicio, Math.max(1, plan?.days || 15) - 1) : '');

/** Lo que falta para pedir otra fecha, o `null`. La base exige lo mismo. */
export function faltaParaOtraFecha(plan, { inicio, motivo }, hoy) {
    if (!inicio) return { campo: 'inicio', texto: 'Elige desde qué día.' };
    if (inicio <= hoy) return { campo: 'inicio', texto: 'Elige una fecha desde mañana.' };
    if (inicio === plan?.start_date) return { campo: 'inicio', texto: 'Esa ya es la fecha de tus vacaciones.' };
    if (!String(motivo || '').trim()) return { campo: 'motivo', texto: 'Escribe el motivo.' };
    return null;
}

/** El aviso cuando en esas fechas ya sale otra persona de la sucursal. */
export const AVISO_DE_CHOQUE = 'En esas fechas ya sale otra persona de la sucursal.';
