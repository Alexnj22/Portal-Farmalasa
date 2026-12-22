/**
 * «¿El dinero se movió hoy?» (Revisión, 2026-12-21).
 *
 * Cuando la caja contesta que un movimiento es de otro día, no se manda solo con
 * el día nuevo: se le pregunta a la persona. Cada lado instala cómo preguntar
 * (`PreguntaDiaDeCaja` en el portal, un aviso del sistema en la app). Sin nadie
 * instalado no se manda.
 */
import { fechaNumerica } from './fecha';

let comoPreguntar = null;
/** @param {(p: { titulo: string, texto: string }) => Promise<boolean>} fn */
export function instalarPreguntaDeDia(fn) {
    comoPreguntar = fn;
    return () => { if (comoPreguntar === fn) comoPreguntar = null; };
}

/** `true` si el dinero se movió hoy; `false` si no, o si no se pudo preguntar. */
export async function preguntarSiFueHoy({ dia, dinero }) {
    if (!comoPreguntar) return null;
    try {
        return await comoPreguntar({
            titulo: '¿El dinero se movió hoy?',
            texto: `Esto${dinero ? ` (${dinero})` : ''} se anotó en la caja del ${fechaNumerica(dia, { anio: false })}, y la caja abierta ya es otra.`,
        }) === true;
    } catch { return null; }
}
