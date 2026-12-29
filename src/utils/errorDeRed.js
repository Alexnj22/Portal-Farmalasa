// ─────────────────────────────────────────────────────────────────────────────
// ¿Esto es que no hubo conexión? Se decide aquí, para el portal y la app.
//
// Cada quien lo dice a su manera, y el patrón estaba copiado en siete archivos:
// a ninguno le sonaba el de la app, y la persona leía «Error: fetch failed:
// UnexpectedException: La conexión de red se perdió» (iPhone, 2026-12-28).
//   · Chrome   «Failed to fetch»          · Safari   «Load failed»
//   · Firefox  «NetworkError when attempting to fetch resource»
//   · iPhone   «fetch failed: UnexpectedException: …», en el idioma del teléfono
//   · Android  «fetch failed: java.net.UnknownHostException: Unable to resolve…»
//
// No entra la función del servidor que no se alcanzó («Failed to send a request
// to the Edge Function»): también sale con internet, si la caída es la función.
// ─────────────────────────────────────────────────────────────────────────────
export const TEXTO_DE_RED = new RegExp([
    'failed to fetch', 'load failed', 'networkerror', 'network request failed', 'fetch failed',
    'AuthRetryableFetchError', 'unable to resolve host',
    '(UnknownHost|SocketTimeout|Socket|Connect|NoRouteToHost|SSLHandshake)Exception',
    'ERR_(INTERNET|NETWORK|NAME_NOT_RESOLVED|CONNECTION)', 'ECONN(RESET|REFUSED|ABORTED)',
    'network connection was lost', 'connection appears to be offline',
].join('|'), 'i');

/** @param {any} e  Un error, el `error` de supabase-js o su texto. */
export function esErrorDeConexion(e) {
    if (!e) return false;
    return TEXTO_DE_RED.test(typeof e === 'string' ? e : `${e.name ?? ''} ${e.message ?? ''}`);
}
