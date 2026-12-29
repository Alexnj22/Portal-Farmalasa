// ─────────────────────────────────────────────────────────────────────────────
// Un guardado que se corta sí se anota: ahí se pierde trabajo.
//
// El error que llega a la pantalla no dice si era leer o guardar; aquí, junto al
// `fetch`, se ven el método y la ruta. Sólo anota DÓNDE se cortó: ni lo que se
// guardaba ni los filtros, que pueden llevar datos de una persona.
// ─────────────────────────────────────────────────────────────────────────────

/** @type {null | ((corte: any) => void)} */
let oyente = null;
export function alCortarseUnGuardado(fn) { oyente = typeof fn === 'function' ? fn : null; }

// Latidos del equipo y el propio reporte: no son trabajo de nadie.
const NO_CUENTAN = /^(registrar_error|touch_session|reclamar_push_del_equipo|soltar_push_del_equipo|registrar_dispositivo_push|soltar_dispositivo_push)$/;
// Las que por su nombre sólo leen. De las demás, la base descarta las que no escriben.
const LEEN = /^(get|search|list|ver|buscar(?!_o_crear))_/;

/**
 * Qué se estaba guardando, o `null` si era una lectura.
 * @returns {{ destino: string, rpc?: string, funcion?: string } | null}
 */
export function guardadoDe(url, metodo) {
    const m = String(metodo || 'GET').toUpperCase();
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(m)) return null;
    const ruta = String(url?.url ?? url).split(/[?#]/)[0];
    const rpc = /\/rest\/v1\/rpc\/([\w-]+)$/.exec(ruta)?.[1];
    // Una función de la base puede ser una lectura: lo decide la base, que lo sabe.
    if (rpc) return NO_CUENTAN.test(rpc) || LEEN.test(rpc) ? null : { destino: rpc, rpc };
    const tabla = /\/rest\/v1\/([\w-]+)$/.exec(ruta)?.[1];
    if (tabla) return { destino: `${m} ${tabla}` };
    const funcion = /\/functions\/v1\/([\w-]+)/.exec(ruta)?.[1];
    if (funcion) return { destino: funcion, funcion };
    const deposito = /\/storage\/v1\/object\/(?!sign\/|list\/|info\/|public\/|authenticated\/)([\w-]+)\//.exec(ruta)?.[1];
    return deposito ? { destino: `archivo en ${deposito}` } : null;
}

export function conGuardadosCortados(pedir) {
    return async (url, opciones = {}) => {
        try {
            return await pedir(url, opciones);
        } catch (error) {
            try {
                const que = oyente && guardadoDe(url, opciones.method ?? url?.method);
                // Lo que canceló la propia pantalla no es un corte.
                if (que && !opciones.signal?.aborted) {
                    oyente({ ...que, error, mandarYa: (cuerpo) => mandarAlSalir(pedir, url, opciones, cuerpo) });
                }
            } catch { /* anotar nunca cambia el error de quien pidió */ }
            throw error;
        }
    };
}

// `keepalive`: sobrevive a que la página se vaya. Con las cabeceras del guardado
// que se cortó, que ya llevan la sesión: aquí no hay tiempo de pedirla.
function mandarAlSalir(pedir, url, opciones, cuerpo) {
    const base = /^(https?:\/\/[^/]+)/.exec(String(url?.url ?? url))?.[1];
    const de = new Headers(opciones.headers ?? url?.headers);
    const sesion = de.get('Authorization');
    if (!base || !sesion) return;
    try {
        Promise.resolve(pedir(`${base}/rest/v1/rpc/registrar_error`, {
            method: 'POST',
            keepalive: true,
            headers: { apikey: de.get('apikey') ?? '', Authorization: sesion, 'Content-Type': 'application/json' },
            body: JSON.stringify(cuerpo),
        })).catch(() => {});
    } catch { /* la página ya se fue */ }
}
