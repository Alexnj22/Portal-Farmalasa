// El código de generación de una factura electrónica, leído del texto de su
// QR. Va aparte de `dtePdfCodigo.js` a propósito: aquél carga pdf.js, y la app
// del personal (que también lo usa) no puede empaquetar ese import.

const UUID_RE = /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/;

/**
 * El código de generación dentro del texto de un QR (Cargar compra → foto o
 * escanear, 2026-12-18). El QR de una factura electrónica lleva la consulta
 * pública de Hacienda —`…/consultaPublica?ambiente=01&codGen=<código>&fechaEmi=…`—,
 * pero hay proveedores que ponen otro sitio o sólo el código: se toma
 * `codGen` si está y, si no, el primer código con forma de código de generación.
 *
 * @param {string|null|undefined} texto
 * @returns {string|null} en mayúsculas, o `null` si el texto no trae uno
 */
export function codigoGeneracionDeTexto(texto) {
    const s = String(texto ?? '').trim();
    if (!s) return null;
    const param = s.match(/[?&]codgen=([^&#\s]+)/i);
    if (param) {
        let v = param[1];
        try { v = decodeURIComponent(v); } catch { /* se queda como vino */ }
        const m = v.match(UUID_RE);
        if (m) return m[0].toUpperCase();
    }
    const m = s.match(UUID_RE);
    return m ? m[0].toUpperCase() : null;
}
