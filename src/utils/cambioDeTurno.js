// Cómo se lee el día de una persona en un cambio de turno. Recibe el día ya
// resuelto: por `resolverTurnoDelDia` (pausa como objeto) o por la base (pausa en
// `pausa_inicio` y `pausa_minutos`).
import { hora12, rango12 } from './hora';

/** «7:00 a. m. – 4:00 p. m.», «Libre», o «Sin horario publicado» si no hay día. */
export function textoDelDia(turno) {
    if (!turno) return 'Sin horario publicado';
    if (!turno.trabaja) return 'Libre';
    return rango12(turno.inicio, turno.fin);
}

/** «Almuerzo 12:00 p. m., 60 min», o `null` si ese día no lleva. */
export function textoDelAlmuerzo(turno) {
    if (!turno?.trabaja) return null;
    const inicio = turno.pausa?.inicio ?? turno.pausa_inicio;
    const minutos = turno.pausa?.minutos ?? turno.pausa_minutos;
    return inicio ? `Almuerzo ${hora12(inicio)}, ${minutos}\u00a0min` : null;
}

/**
 * Por qué ese día no se puede cambiar, o `null`. Los mismos textos con que la
 * base lo frena al aprobar: sin horario publicado, o los dos con el día libre.
 * Si no se pudo leer el horario de ninguno y se pide por otra persona, no se
 * afirma nada: puede ser que quien pide no vea esos horarios.
 */
export function motivoDelDia(dias, { nombrePropio, nombreCompanero, esPropia }) {
    if (!dias || (!dias.propio && !dias.companero && !esPropia)) return null;
    const falta = !dias.propio ? nombrePropio : !dias.companero ? nombreCompanero : null;
    if (falta) return `El horario de ${falta} para ese día no está publicado.`;
    if (!dias.propio.trabaja && !dias.companero.trabaja) return 'Los dos tienen libre ese día: no hay turno que cambiar.';
    return null;
}

/** De la vista previa, el antes y el después de una persona. */
export const cambioDe = (plan, empleadoId) =>
    (plan?.personas || []).find((p) => String(p.employee_id) === String(empleadoId)) ?? null;

/**
 * Lo que hay que saber antes de aprobar, sin que lo impida: que la otra persona
 * no lo ha aceptado y que alguien se queda sin día de descanso.
 * `personas`: `[{ id, nombre }]`, con quien lo pide primero.
 */
export function avisosDelCambio(plan, personas) {
    if (!plan?.puede) return [];
    const avisos = plan.falta_aceptar ? [`Falta que ${personas[1].nombre} acepte.`] : [];
    for (const p of personas) {
        if (cambioDe(plan, p.id)?.sin_descanso) avisos.push(`${p.nombre} se queda sin día de descanso esa semana.`);
    }
    return avisos;
}
