import { supabase } from '../supabaseClient';

// ═══════════════════════════════════════════════════════════════════════════
// «Para qué sirve» cada producto (ola de la venta, 16; usuario 2026-12-12).
// La IA (`describir-principios`) escribe un texto por combinación de
// principios activos y lo deja en BORRADOR; se muestra con su estado. Revisar
// exige `productos_editar_datos`. Ninguna función lanza.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * El texto de cada producto (hasta 200), aprobado o en borrador: `estado`
 * ('aprobada' | 'borrador') para que la pantalla diga cuando no está aprobado
 * (decisión del usuario, 2026-12-12). Los rechazados y los productos sin
 * principio activo no vienen. Devuelve
 * `{ porProducto: Map<id, { principio, texto, estado }>, error }`.
 */
export async function descripcionesDeProductos(ids) {
    const lista = [...new Set((ids || []).map(Number).filter(n => n > 0))].slice(0, 200);
    if (!lista.length) return { porProducto: new Map(), error: null };
    const { data, error } = /** @type {{ data: { product_id: number, principio: string, texto: string, estado: string }[] | null, error: any }} */ (
        await supabase.rpc('descripciones_de_productos', { p_productos: lista }));
    if (error) return { porProducto: new Map(), error: error.message };
    return {
        porProducto: new Map((Array.isArray(data) ? data : []).map(d => [d.product_id, { principio: d.principio, texto: d.texto, estado: d.estado }])),
        error: null,
    };
}

/**
 * Para revisar. `estado`: 'borrador' (por defecto), 'aprobada', 'rechazada' o
 * null. Cada una: `{ id, principio, texto, estado, productos, ejemplos,
 * created_at, revisado_at }`. Devuelve `{ descripciones, error }`.
 */
export async function listarDescripciones({ estado = 'borrador' } = {}) {
    const { data, error } = await supabase.rpc('descripciones_lista', { p_estado: estado });
    if (error) return { descripciones: [], error: error.message };
    return { descripciones: Array.isArray(data) ? data : [], error: null };
}

/**
 * Aprueba o rechaza en bloque (hasta 1000). `texto` corrige el texto al
 * aprobar UNA. Devuelve `{ decididas, error }`.
 */
export async function decidirDescripciones(ids, estado, { texto = null } = {}) {
    const { data, error } = /** @type {{ data: { decididas?: number } | null, error: any }} */ (
        await supabase.rpc('descripcion_decidir', {
        p_ids: (ids || []).map(Number), p_estado: estado, p_texto: texto?.trim() || null,
    }));
    if (error) return { decididas: 0, error: error.message };
    return { decididas: Number(data?.decididas ?? 0), error: null };
}
