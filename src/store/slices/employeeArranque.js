// Lo de esta porción que hace falta para ABRIR el portal. Lo demás vive en
// `employeeSlice.js` y se baja al primer uso (ver `porcionesDiferidas.js`).
import { safeJsonParse, CACHE_KEYS, persistEmployees } from '../utils';
import {
    fetchAttendanceSince, fetchMarcasDespuesDe, insertAttendancePunch, deleteAttendancePunch, fetchAttendancePunchDetails,
    updateAttendancePunch,
} from '../../data/employees';
import { recalcularPorMarcas } from '../../data/recalculoDeHoras';
import * as almacen from '@plataforma/almacen';

// `fetchBoot` reemplaza el padrón entero, y cada ficha nueva llega con
// `attendance: []`. Si la lectura de marcas terminó ANTES (la vista la pide al
// montarse, con el padrón del caché, mientras el boot sigue en vuelo), el
// reemplazo las borraba y `attendanceLoaded` quedaba en true con 0 marcas:
// ninguna vista volvía a pedirlas. Medido en pruebas el 2026-11-24 en
// Auditoría de tiempos al recargar.
//
// Con marcas ya cargadas, cada ficha conserva las que tenía en memoria (que
// incluyen las que se agregaron o corrigieron después de leer) y, si no
// estaba en el padrón anterior, toma las de la última lectura.
export function conservarMarcas(nuevas, state) {
    if (!state?.attendanceLoaded) return nuevas;
    const previas = new Map((state.employees || []).map((e) => [String(e.id), e]));
    const cargadas = state.marcasCargadas || {};
    return nuevas.map((e) => {
        const k = String(e.id);
        const prev = previas.get(k);
        const marcas = prev ? prev.attendance : cargadas[k];
        return Array.isArray(marcas) ? { ...e, attendance: marcas } : e;
    });
}

// Junta lo recién leído con lo que hay en memoria. Desde `corte` manda lo leído
// (así se va la marca borrada por otra persona); lo anterior se queda. Con
// `corte: Infinity` sólo agrega: es la lectura de las nuevas.
//
// `antes` son las fichas de cuando se PIDIÓ. Lo que apareció, cambió o se quitó
// en memoria mientras la respuesta venía en camino es más nuevo que ella, y gana.
// Quien no cambió conserva su ficha, para no repintar.
const huella = (a) => `${a.id}|${a.timestamp}|${a.type}|${JSON.stringify(a.details ?? null)}`;
function juntarMarcas(state, byEmp, { corte, antes, dias }) {
    const previas = new Map((antes || []).map((e) => [String(e.id), e.attendance || []]));
    let cambio = false;
    const next = (state.employees || []).map((e) => {
        const k = String(e.id);
        const ahora = e.attendance || [];
        const alPedir = new Map((previas.get(k) || []).map((a) => [String(a.id), huella(a)]));
        const junta = new Map();
        for (const a of ahora) if (+new Date(a.timestamp) < corte) junta.set(String(a.id), a);
        for (const a of byEmp.get(k) || []) junta.set(String(a.id), a);
        for (const a of ahora) if (alPedir.get(String(a.id)) !== huella(a)) junta.set(String(a.id), a);
        const siguen = new Set(ahora.map((a) => String(a.id)));
        for (const id of alPedir.keys()) if (!siguen.has(id)) junta.delete(id);
        const lista = [...junta.values()].sort((a, b) => +new Date(a.timestamp) - +new Date(b.timestamp));
        if (lista.map(huella).join() === ahora.map(huella).join()) return e;
        cambio = true;
        return { ...e, attendance: lista };
    });
    // Para quien todavía no está en el padrón (ver `conservarMarcas`).
    const marcasCargadas = { ...state.marcasCargadas };
    for (const [k, l] of byEmp) {
        const leidas = new Set(l.map((a) => String(a.id)));
        marcasCargadas[k] = [...(marcasCargadas[k] || []).filter((a) => +new Date(a.timestamp) < corte && !leidas.has(String(a.id))), ...l];
    }
    const attendanceDias = Math.max(state.attendanceDias || 0, dias);
    if (!cambio) return { attendanceDias, marcasCargadas };
    persistEmployees(next);
    return { employees: next, attendanceDias, marcasCargadas };
}

const porEmpleado = (filas) => {
    const m = new Map();
    for (const a of filas || []) {
        const k = String(a.employee_id);
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(a);
    }
    m.forEach((l) => l.sort((a, b) => +new Date(a.timestamp) - +new Date(b.timestamp)));
    return m;
};

// El número de la última marca LEÍDA. No sale de las fichas: ahí entra también la
// que uno mismo agrega, y puede haber otras anteriores sin leer.
let ultimaLeida = 0;
const anotarUltima = (filas) => { for (const f of filas || []) if (Number(f.id) > ultimaLeida) ultimaLeida = Number(f.id); };

export const createEmployeeArranque = (set, get) => ({
    employees: safeJsonParse(almacen.leer(CACHE_KEYS.EMPLOYEES), []) || [],
    attendanceLoaded: false,
    attendanceDias: 0,
    // Las marcas de la última lectura, por empleado. Las usa `fetchBoot` para
    // no perderlas al reemplazar el padrón (ver `conservarMarcas`).
    marcasCargadas: {},
    // Sube cada vez que alguien sale: una lectura que contesta después era de la
    // persona anterior y se descarta.
    sesionDeMarcas: 0,

    // Las del marcador son del equipo, no de una persona: con ellas decide si
    // toca entrada o salida. El aviso de «sesión cerrada» llega a todas las
    // pestañas, a veces cuando el marcador ya cargó, y no las debe tocar.
    marcasDelMarcador: false,

    olvidarMarcas: () => set((state) => (state.marcasDelMarcador ? state : {
        attendanceLoaded: false, attendanceDias: 0, marcasCargadas: {},
        sesionDeMarcas: (state.sesionDeMarcas || 0) + 1,
        employees: (state.employees || []).map((e) => (e.attendance?.length ? { ...e, attendance: [] } : e)),
    })),

    setEmployees: (updater) => set((state) => {
        const next = typeof updater === 'function' ? updater(state.employees) : updater;
        persistEmployees(next);
        return { employees: next };
    }),

    // `attendanceDias` recuerda cuántos días cubre la copia cargada. Antes
    // bastaba `attendanceLoaded`: el Inicio cargaba 14 días y Auditoría de
    // asistencia, que pide 62, recibía esos 14 (auditoría 2026-10-21).
    //
    // `releer`: para lo que se mira en vivo. Sin eso, con la copia ya cargada
    // no vuelve a la base y las marcas se quedan como al entrar.
    loadAttendanceLastDays: async (days = 15, { releer = false } = {}) => {
        const state = get();
        if (!releer && state.attendanceLoaded && (state.attendanceDias || 0) >= days) return true;
        try {
            const sinceISO = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
            const { data: attData, error } = await fetchAttendanceSince(sinceISO);
            if (error || get().sesionDeMarcas !== state.sesionDeMarcas) return false;

            anotarUltima(attData);
            const byEmp = porEmpleado(attData);

            if (get().attendanceLoaded) {
                set((st) => juntarMarcas(st, byEmp, { corte: +new Date(sinceISO), antes: state.employees, dias: days }));
                return true;
            }

            set((state) => {
                const next = state.employees.map((e) => ({
                    ...e,
                    attendance: byEmp.get(String(e.id)) || e.attendance || [],
                }));
                persistEmployees(next);
                return {
                    employees: next,
                    attendanceLoaded: true,
                    attendanceDias: days,
                    marcasCargadas: Object.fromEntries(byEmp),
                };
            });
            return true;
        } catch { return false; }
    },

    // Sólo lo que entró desde la última lectura. No ve una marca corregida ni
    // borrada: para eso, de vez en cuando, `loadAttendanceLastDays` con `releer`.
    leerMarcasNuevas: async (days = 2) => {
        if (!get().attendanceLoaded || !ultimaLeida) return get().loadAttendanceLastDays(days, { releer: true });
        try {
            const { employees: antes, sesionDeMarcas } = get();
            const { data, error } = await fetchMarcasDespuesDe(ultimaLeida);
            if (error || get().sesionDeMarcas !== sesionDeMarcas) return false;
            anotarUltima(data);
            if (data.length) set((st) => juntarMarcas(st, porEmpleado(data), { corte: Infinity, antes, dias: 0 }));
            return true;
        } catch { return false; }
    },

    // Mezcla marcajes que llegaron por la vía del kiosco (RPC validado por
    // dispositivo, sin sesión) dentro del estado local de empleados.
    //
    // El kiosco no puede usar `loadAttendanceLastDays`: ése lee `attendance`
    // directo y sin sesión la policy lo rechaza — devolvía cero filas y el
    // motor resolvía «entrada» en cada escaneo porque creía que nadie había
    // marcado nunca.
    mergeKioskAttendance: (rows) => {
        const lista = Array.isArray(rows) ? rows : [];
        if (!lista.length) return;

        const porEmpleado = new Map();
        for (const r of lista) {
            const k = String(r.employee_id);
            if (!porEmpleado.has(k)) porEmpleado.set(k, []);
            porEmpleado.get(k).push(r);
        }

        set((state) => ({
            employees: state.employees.map((emp) => {
                const nuevos = porEmpleado.get(String(emp.id));
                if (!nuevos) return emp;

                const porId = new Map((emp.attendance || []).map((p) => [String(p.id), p]));
                for (const p of nuevos) porId.set(String(p.id), p);

                return {
                    ...emp,
                    attendance: [...porId.values()].sort(
                        (a, b) => +new Date(a.timestamp) - +new Date(b.timestamp)
                    ),
                };
            }),
        }));
    },

    getAllAttendance: () => {
        return (get().employees || []).flatMap((emp) =>
            (emp.attendance || []).map((att) => ({ ...att, employeeId: emp.id, id: `${emp.id}-${att.timestamp}` }))
        );
    },

    insertAttendancePunchAt: async (employeeId, timestamp, type, details = {}) => {
        const { data: newPunch, error } = await insertAttendancePunch({ employee_id: employeeId, timestamp, type, details });
        if (error) throw error;

        set(state => ({
            employees: state.employees.map(emp => {
                if (String(emp.id) !== String(employeeId)) return emp;
                const exists = (emp.attendance || []).some(p => String(p.id) === String(newPunch.id));
                if (exists) return emp;
                const updated = [...(emp.attendance || []), newPunch]
                    .sort((a, b) => +new Date(a.timestamp) - +new Date(b.timestamp));
                return { ...emp, attendance: updated };
            })
        }));

        // Las horas de ese día, al momento. No lanza: la marca ya quedó.
        const horas = await recalcularPorMarcas(employeeId, timestamp);
        return { ...newPunch, horas };
    },

    // action: 'CONFIRM' | 'REJECT' | 'ADJUST'
    // options: { confirmedBy, confirmedByName, adjustedTimestamp }
    confirmAttendancePunch: async (punchId, employeeId, action, options = {}) => {
        const { confirmedBy, confirmedByName, adjustedTimestamp } = options;
        // De qué momento era, antes de tocarla: después ya no está.
        const momentoDeAntes = (get().employees || []).find(e => String(e.id) === String(employeeId))
            ?.attendance?.find(p => String(p.id) === String(punchId))?.timestamp ?? null;

        try {
            if (action === 'REJECT') {
                const { error } = await deleteAttendancePunch(punchId);
                if (error) throw error;

                set(state => ({
                    employees: state.employees.map(emp => {
                        if (String(emp.id) !== String(employeeId)) return emp;
                        return { ...emp, attendance: (emp.attendance || []).filter(p => String(p.id) !== String(punchId)) };
                    })
                }));

            } else {
                // CONFIRM or ADJUST — read current details first
                const { data: row, error: fetchErr } = await fetchAttendancePunchDetails(punchId);
                if (fetchErr) throw fetchErr;

                const newDetails = {
                    ...(/** @type {any} */ (row?.details) || {}),
                    pendingHRReview: false,
                    confirmedBy: confirmedBy || null,
                    confirmedByName: confirmedByName || null,
                    confirmedAt: new Date().toISOString(),
                };

                const updatePayload = { details: newDetails };
                if (action === 'ADJUST' && adjustedTimestamp) {
                    updatePayload.timestamp = adjustedTimestamp;
                }

                const { error: updateErr } = await updateAttendancePunch(punchId, updatePayload);
                if (updateErr) throw updateErr;

                set(state => ({
                    employees: state.employees.map(emp => {
                        if (String(emp.id) !== String(employeeId)) return emp;
                        return {
                            ...emp,
                            attendance: (emp.attendance || []).map(p => {
                                if (String(p.id) !== String(punchId)) return p;
                                return {
                                    ...p,
                                    details: newDetails,
                                    ...(action === 'ADJUST' && adjustedTimestamp ? { timestamp: adjustedTimestamp } : {}),
                                };
                            })
                        };
                    })
                }));
            }

            get().appendAuditLog(
                action === 'REJECT' ? 'ATTENDANCE_PUNCH_REJECTED' : action === 'ADJUST' ? 'ATTENDANCE_PUNCH_ADJUSTED' : 'ATTENDANCE_PUNCH_CONFIRMED',
                employeeId,
                { punchId, action, confirmedBy, confirmedByName, adjustedTimestamp: adjustedTimestamp || null }
            ).catch(console.error);

            // Confirmar no cambia ninguna hora; ajustar toca el día de antes y el nuevo.
            if (action === 'CONFIRM') return 'al_dia';
            return await recalcularPorMarcas(employeeId, momentoDeAntes, action === 'ADJUST' ? adjustedTimestamp : null);

        } catch (err) {
            console.error('❌ Error al confirmar marcaje:', err);
            throw err;
        }
    },
});
