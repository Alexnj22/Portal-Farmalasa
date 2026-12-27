/**
 * Reportes sueltos que revisa sólo administración.
 *
 * El archivo vive en el bucket privado `reportes-privados` y quién lo puede
 * leer lo decide la base (`puede_ver_reportes_privados`), no esta pantalla:
 * a quien no le toca, el almacén le contesta que no existe.
 */
import { supabase } from '../supabaseClient';

/** El contenido del reporte, o `null` si no existe o no le toca verlo. */
export async function leerReportePrivado(clave) {
    if (!/^[a-z0-9-]{20,60}$/.test(String(clave || ''))) return { html: null, error: null };
    const { data, error } = await supabase.storage.from('reportes-privados').download(`${clave}.html`);
    if (error) {
        // Al bajar un archivo, el almacén a veces trae el estado sólo en la
        // respuesta original, que los tipos no declaran.
        const e = /** @type {any} */ (error);
        const estado = Number(e.status ?? e.statusCode ?? e.originalError?.status);
        const noEsta = [400, 403, 404].includes(estado);
        return { html: null, error: noEsta ? null : error };
    }
    return { html: await data.text(), error: null };
}
