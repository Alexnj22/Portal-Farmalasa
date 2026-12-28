/**
 * Reportes sueltos que revisa sólo administración.
 *
 * El archivo vive en el bucket privado `reportes-privados` y quién lo puede
 * leer lo decide la base (`puede_ver_reportes_privados`), no esta pantalla:
 * a quien no le toca, el almacén le contesta que no existe, y la lista le
 * llega vacía.
 */
import { supabase } from '../supabaseClient';
import { fechaTexto } from '../utils/fecha';

const BUCKET = 'reportes-privados';
const CLAVE = /^[a-z0-9-]{20,60}$/;
// Lo justo para bajarlo en seguida: el enlace no se guarda ni se muestra.
const FIRMA_SEGUNDOS = 60;

/** `Reporte del 3 de marzo de 2026`: el archivo no trae otro nombre a la vista. */
export const tituloDeReporte = (r) => `Reporte del ${fechaTexto(r?.creado, { day: 'numeric', month: 'long', year: 'numeric' })}`;

/** Los reportes que esta persona puede abrir, del más nuevo al más viejo. */
export async function listarReportesPrivados() {
    const { data, error } = await supabase.storage.from(BUCKET)
        .list('', { limit: 100, sortBy: { column: 'created_at', order: 'desc' } });
    if (error) return { data: null, error };
    const reportes = (data || [])
        .map((o) => ({ clave: String(o.name).replace(/\.html$/, ''), creado: o.created_at }))
        .filter((r) => CLAVE.test(r.clave));
    return { data: reportes, error: null };
}

/**
 * El contenido del reporte, o `null` si no existe o no le toca verlo.
 *
 * Con enlace firmado y no con `.download()`: ése entrega un `Blob`, y el de
 * React Native no tiene `.text()`. En la app el archivo bajaba bien y la
 * pantalla decía «No se pudo abrir el reporte».
 */
export async function leerReportePrivado(clave) {
    if (!CLAVE.test(String(clave || ''))) return { html: null, error: null };
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(`${clave}.html`, FIRMA_SEGUNDOS);
    if (error) {
        const e = /** @type {any} */ (error);
        const noEsta = [400, 403, 404].includes(Number(e.status ?? e.statusCode));
        return { html: null, error: noEsta ? null : error };
    }
    const res = await fetch(data.signedUrl);
    if (!res.ok) return { html: null, error: new Error(`No se pudo descargar el reporte (HTTP ${res.status}).`) };
    return { html: await res.text(), error: null };
}
