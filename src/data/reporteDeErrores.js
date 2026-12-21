import { supabase } from '../supabaseClient';
import { ponerReportero } from '../utils/errorMessages';

/**
 * Cada falla que la persona ve como frase amable le llega a Soporte con el
 * texto real (regla del usuario del 2026-12-21: «para un usuario normal solo
 * decir que algo falló … y avisarme a mí que falló algo»).
 *
 * El receptor es `registrar_error(pantalla, accion, mensaje, detalle)`. La base
 * firma al empleado y a la sucursal con la sesión, así que aquí no se manda
 * quién. También deduplica y limita la cadencia, y nunca lanza.
 *
 * **Nunca lanza ni avisa.** Si el receptor no existe todavía, o la base está
 * caída, el fallo se traga: un reporte que falla no puede volverse otro error
 * en pantalla, ni otro reporte (no pasa por `mensajeAmigable`).
 *
 * @param {() => string} dondeEstoy  la ruta de la pantalla. La da la plataforma:
 *   el núcleo no conoce al navegador ni al enrutador de la app.
 * @param {string|null} version  qué versión corre (portal o app).
 */
export function instalarReporteDeErrores(dondeEstoy, version = null) {
    ponerReportero(({ crudo, codigo, status }) => {
        let pantalla = null;
        try { pantalla = dondeEstoy?.() ?? null; } catch { /* sin ruta */ }
        return Promise.resolve(supabase.rpc('registrar_error', {
            pantalla,
            accion: null,
            // Un token en un mensaje de error no sale del equipo.
            mensaje: String(crudo).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]').slice(0, 1000),
            detalle: { codigo: codigo ?? null, status: status ?? null, version },
        })).then(() => {}, () => {});
    });
}
