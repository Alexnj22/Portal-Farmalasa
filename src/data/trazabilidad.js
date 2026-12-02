/* Informe de trazabilidad de un producto (2026-12-02).
 *
 * Dos funciones de la base, las dos piden el módulo `trazabilidad`:
 * `trazabilidad_buscar` (recepciones de un producto por el buscador único, y
 * productos erróneos por la descripción de su factura) y `trazabilidad_informe`
 * (todo lo de UNA recepción en un objeto). Nunca lanzan: devuelven el error. */
import { supabase } from '../supabaseClient';

/** @returns {Promise<{ data: object[], error: Error|null }>} */
export async function buscarRecepciones(texto) {
    const { data, error } = await supabase.rpc('trazabilidad_buscar', { p_q: texto });
    if (error) return { data: [], error };
    return { data: Array.isArray(data) ? data : [], error: null };
}

/** @returns {Promise<{ data: object|null, error: Error|null }>} */
export async function fetchInformeDeTrazabilidad(tipo, id) {
    const { data, error } = await supabase.rpc('trazabilidad_informe', { p_tipo: tipo, p_id: id });
    if (error) return { data: null, error };
    return { data: data ?? null, error: null };
}
