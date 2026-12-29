import { supabase } from '../supabaseClient';
import { ponerReportero } from '../utils/errorMessages';
import { TEXTO_DE_RED } from '../utils/errorDeRed';
import { alCortarseUnGuardado } from '../utils/guardadosCortados';
import { escucharSalida, escucharVisibilidad, visibilidad } from '@plataforma/cicloDeVida';

// ── Lo que se corta porque la página se va no es una falla ──────────────────
// Al actualizar o recargar, el navegador cancela las lecturas en curso y cada
// una llega aquí como error de red, ANTES de avisar que la página se va (medido
// en Firefox el 2026-12-28: 0.1 a 0.7 s antes). Por eso un corte espera: si la
// página se va, se descarta.
const CORTE = new RegExp(`${TEXTO_DE_RED.source}|AbortError|operation was aborted|Failed to send a request to the Edge Function|imported module|Importing a module script`, 'i');
// Lo que la persona pidió y no salió, y la pantalla que no abrió: se reportan
// aunque pasen una vez. Un corte de lectura, sólo si se repite.
const SIEMPRE = /Failed to send a request to the Edge Function|imported module|Importing a module script/i;
// «No se pudieron leer las marcas»: junto a un corte, es el mismo corte.
const SIN_CAUSA = /^No se pud(o|ieron)\b[^:]*$/i;
// Lo que la app ya le dijo a la persona. El corte de verdad se anotó al traducirlo.
const YA_DICHO = /^Sin (internet|conexión)\b/i;
const ESPERA = 4_000;
const REPETIDO_DESDE = 5_000;
const REPETIDO_HASTA = 5 * 60_000;
const JUNTO = 10_000;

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
    let yendose = false;
    let cortes = [];
    let guardadoCortado = -Infinity; // ya queda anotado como guardado: el error que ve la pantalla es el mismo
    const enEspera = new Map(); // el reloj → qué hacer si la página se va antes

    escucharSalida(() => {
        yendose = true;
        enEspera.forEach((alSalir, reloj) => { clearTimeout(reloj); alSalir?.(); });
        enEspera.clear();
    });
    // La página que vuelve de estar guardada, o la app que vuelve al frente.
    escucharVisibilidad(() => { if (visibilidad() === 'visible') yendose = false; });

    const mandar = ({ crudo, codigo, status }, pantalla, detalle = {}) => Promise.resolve(supabase.rpc('registrar_error', {
        pantalla,
        accion: null,
        // Un token en un mensaje de error no sale del equipo.
        mensaje: String(crudo).replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[token]').slice(0, 1000),
        detalle: { codigo: codigo ?? null, status: status ?? null, version, ...detalle },
    })).then(() => {}, () => {});

    ponerReportero((falla) => {
        let pantalla = null;
        try { pantalla = dondeEstoy?.() ?? null; } catch { /* sin ruta */ }
        const texto = String(falla.crudo);
        if (YA_DICHO.test(texto)) return undefined;
        const corte = CORTE.test(texto);
        if (!corte && !SIN_CAUSA.test(texto)) return mandar(falla, pantalla);
        if (yendose) return undefined;

        const cuando = Date.now();
        const repetido = cortes.some((c) => cuando - c >= REPETIDO_DESDE && cuando - c <= REPETIDO_HASTA);
        if (corte) cortes = [...cortes.filter((c) => cuando - c <= REPETIDO_HASTA), cuando];
        const reloj = setTimeout(() => {
            enEspera.delete(reloj);
            const va = corte
                ? SIEMPRE.test(texto) || (repetido && Math.abs(guardadoCortado - cuando) > JUNTO)
                : !cortes.some((c) => Math.abs(c - cuando) <= JUNTO);
            if (va) mandar(falla, pantalla);
        }, ESPERA);
        enEspera.set(reloj, null);
        return undefined;
    });

    // Un guardado directo que se corta se anota siempre, aunque sea uno solo: el
    // error que ve la pantalla no dice que era un guardado. No avisa a nadie por
    // sí solo; eso lo decide la base.
    alCortarseUnGuardado(({ destino, rpc, funcion, error, mandarYa }) => {
        let pantalla = null;
        try { pantalla = dondeEstoy?.() ?? null; } catch { /* sin ruta */ }
        if (!funcion) guardadoCortado = Date.now();
        const detalle = { codigo: null, status: null, version, guardado: true, ...(rpc ? { rpc } : {}) };
        const alSalir = () => mandarYa({
            pantalla, accion: null, mensaje: `Guardado cortado al salir: ${destino}`, detalle: { ...detalle, al_salir: true },
        });
        if (yendose) { alSalir(); return; }
        const reloj = setTimeout(() => {
            enEspera.delete(reloj);
            // El de una función del servidor ya lo reporta la pantalla.
            if (!funcion) mandar({ crudo: `Guardado cortado: ${destino} · ${error?.name ?? 'Error'}: ${error?.message ?? error}`, codigo: null, status: null }, pantalla, detalle);
        }, ESPERA);
        enEspera.set(reloj, alSalir);
    });
}
