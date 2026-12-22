/** Lo más que puede durar la petición que cierra la sesión en el servidor. */
export const PLAZO_CIERRE_MS = 8000;

/**
 * `fetch` con un plazo SÓLO para `/auth/v1/logout`. auth-js no le pone uno, y
 * quien entra después espera a que esa petición termine: colgada 45 s, esperaba
 * 45 s. Se corta la petición y no la espera, porque un cierre viejo que sigue
 * vivo borra al contestar la sesión de quien ya entró. Cortada, auth-js no borra
 * nada, y la clave de quien salió la quita `doLogout`.
 *
 * `AbortController` a mano y no `AbortSignal.timeout`/`any`: el teléfono no los
 * trae en todas sus versiones.
 */
export function conPlazoAlCerrar(pedir, plazo = PLAZO_CIERRE_MS) {
    return async (url, opciones = {}) => {
        if (!String(url?.url ?? url).includes('/auth/v1/logout')) return pedir(url, opciones);
        const corte = new AbortController();
        const suya = opciones.signal;
        const cortar = () => corte.abort();
        if (suya?.aborted) cortar(); else suya?.addEventListener('abort', cortar);
        const reloj = setTimeout(cortar, plazo);
        try {
            return await pedir(url, { ...opciones, signal: corte.signal });
        } finally {
            clearTimeout(reloj);
            suya?.removeEventListener('abort', cortar);
        }
    };
}
