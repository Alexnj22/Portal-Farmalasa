import { hora12 } from './hora';
import { relojSV, ultimoDiaDelMes } from './fecha';
// ── La quincena y las horas de la auditoría de asistencia ────────────────────
//
// Extraídas de `AttendanceAuditView.jsx` (1,497 líneas) por el mismo motivo que
// ya movió a `data/attendanceAudit.js` sus tres hermanas: **son matemática pura
// y adentro de la vista no se podían probar**. El comentario que quedó allá lo
// dice explícitamente; esto termina esa mudanza.
//
// Lo que decide este archivo no es cosmético: de acá salen las fechas del
// período que se paga. Un borde mal puesto mueve un día de trabajo de una
// quincena a la otra.
//
// **Todo se calcula restando seis horas a UTC, nunca con la hora local.** El
// portal corre en navegadores de El Salvador pero también en crons que viven en
// UTC, y una fecha local a las 02:00 SV ya es el día siguiente allá. Restar el
// huso a mano es lo que hace que las dos den lo mismo.


/** Ahora, corrido a la hora de El Salvador para poder leerlo con `getUTC*`. */
const ahoraSV = (t = Date.now()) => relojSV(t);

/** El lunes de la semana en curso, en `YYYY-MM-DD`. */
export function getMondayOfCurrentWeek(ahora = Date.now()) {
    const cst = ahoraSV(ahora);
    // `(getUTCDay() + 6) % 7` convierte domingo=0 en 6, así que la semana
    // arranca el LUNES. Con `getUTCDay()` a secas, el domingo saltaría a la
    // semana siguiente y el turno de ese día quedaría en el período equivocado.
    cst.setUTCDate(cst.getUTCDate() - (cst.getUTCDay() + 6) % 7);
    return cst.toISOString().slice(0, 10);
}

/** Una hora ISO, en 12 horas y hora de El Salvador. `–` si no hay. */
export function fmtTimeCSTStr(isoStr) {
    if (!isoStr) return '–';
    return hora12(isoStr) || '–';
}

/** Un `HH:MM` de horario, en 12 horas. No lleva huso: ya es hora de pared. */
export function formatTime12h(t) {
    if (!t) return '–';
    return hora12(String(t)) || '–';
}

// ── De dónde vino cada marcación ────────────────────────────────────────────
// Las tres son excluyentes en la pantalla pero NO en el dato: una marcación
// insertada automáticamente y después editada a mano es las dos cosas. El orden
// en que la vista las pregunta es lo que decide qué distintivo gana.
export const isEditedPunch  = (p) => !!(p?.details?.manualAudit || p?.details?.editedBy || p?.details?.auditedByName);
export const isAutoPunch    = (p) => !!(p?.details?.autoInserted);
/** Con alerta y sin revisar por Talento Humano: frena el cierre de la quincena
 *  (2026-12-23). También la salida que se puso sola —antes se excluía, y sin
 *  poder revisarla la quincena no cerraría nunca— y la salida normal marcada
 *  antes de la hora, que el kiosco anota en `salidaTemprana` sin más alerta.
 *  Gemela de `public.marcacion_con_alerta`: se mueven juntas. */
export const isPendingPunch = (p) => {
    const d = p?.details;
    if (!d) return false;
    if (d.pendingHRReview && !['false', '0'].includes(String(d.pendingHRReview))) return true;
    return !!d.salidaTemprana && typeof d.salidaTemprana === 'object' && !Array.isArray(d.salidaTemprana) && !d.hrReviewedAt && !d.confirmedAt;
};

/** Por qué tiene alerta, en palabras. */
export function motivoDeAlerta(p) {
    const d = p?.details || {};
    if (d.autoInserted) return 'La salida se puso sola a la hora del turno';
    if (d.skipReason) return d.skipReason;
    if (d.salidaTemprana?.minutos) return `Salió ${d.salidaTemprana.minutos} min antes de su hora`;
    return 'Marcación por revisar';
}

// ── Los bordes del período que se paga ──────────────────────────────────────
// Del 1 al 15, y del 16 al último día del mes. El último día se pregunta, no se
// asume: 28, 29, 30 y 31 son todos posibles y febrero cambia según el año.

/** La quincena en curso, por su día de inicio. */
export function getCurrentQuincenaStart(ahora = Date.now()) {
    const cst = ahoraSV(ahora);
    const y = cst.getUTCFullYear(), m = String(cst.getUTCMonth() + 1).padStart(2, '0');
    return `${y}-${m}-${cst.getUTCDate() <= 15 ? '01' : '16'}`;
}

/** El último día de la quincena que arranca en `start`. */
export function getQuincenaEnd(start) {
    const d = new Date(start + 'T12:00:00Z');
    if (d.getUTCDate() === 1) return `${start.slice(0, 7)}-15`;
    const lastDay = new Date(d.getUTCFullYear(), d.getUTCMonth() + 1, 0).getDate();
    return `${start.slice(0, 7)}-${String(lastDay).padStart(2, '0')}`;
}

export function prevQuincena(start) {
    const d = new Date(start + 'T12:00:00Z');
    if (d.getUTCDate() === 1) {
        const prev = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 16));
        return prev.toISOString().slice(0, 10);
    }
    return `${start.slice(0, 7)}-01`;
}

export function nextQuincena(start) {
    const d = new Date(start + 'T12:00:00Z');
    if (d.getUTCDate() === 1) return `${start.slice(0, 7)}-16`;
    const nxt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    return nxt.toISOString().slice(0, 10);
}

/**
 * La quincena que se propone al abrir un período nuevo: la que corre hoy.
 * Del 1 al 15, o del 16 al último día del mes. `hoy` es 'AAAA-MM-DD' (hora de
 * El Salvador); el último día se calcula sin `toISOString`, que en UTC puede
 * caer en el mes siguiente.
 *
 * Vivía en `planilla.js`, que la re-exporta. Se mudó acá el 2026-10-24 sin
 * cambiar una línea: el portal la usa al abrir el formulario de período nuevo
 * —en `App.jsx`, o sea en el arranque— y por ella el arranque bajaba las reglas
 * de la nómina enteras (2.6 kB gzip) para todo el mundo tras cada despliegue.
 */
export function quincenaPorDefecto(hoy) {
    const mes = String(hoy).slice(0, 7);
    if (Number(String(hoy).slice(8, 10)) <= 15) return { start_date: `${mes}-01`, end_date: `${mes}-15` };
    return { start_date: `${mes}-16`, end_date: ultimoDiaDelMes(mes) };
}

/**
 * ¿La suspensión lleva descuento de sueldo? `true` / `false` según lo decidió
 * Talento Humano, `null` si nadie lo decidió todavía.
 *
 * Vivía en `planilla.js`, que la re-exporta y la usa al generar la quincena.
 * Se mudó acá el 2026-10-24 por el mismo motivo que `quincenaPorDefecto`: la
 * ficha de la persona la pinta en su historial, y desde allá cargaba las
 * reglas de la nómina enteras. Acá viaja en el arranque, y son tres líneas.
 */
export function descuentoDeSuspension(ev) {
    const m = (ev?.metadata && typeof ev.metadata === 'object') ? ev.metadata : {};
    const v = m.descuento_de_sueldo;
    return v === true || v === false ? v : null;
}
