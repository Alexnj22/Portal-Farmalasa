import { supabase } from '../supabaseClient';

// ═══════════════════════════════════════════════════════════════════════════
// Revisión de las categorías que propone la IA (ola de la venta, 11; usuario
// 2026-12-12). La categoría del producto (`products.tipo_medicamento`) decide
// el canje de puntos y alimenta la venta cruzada. La IA (`clasificar-categorias`)
// sólo escribe un BORRADOR; aquí se revisa y se aprueba o rechaza. Ver y decidir
// exigen `productos_editar_datos`. Ninguna función lanza.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Las propuestas. `estado`: 'pendiente' (por defecto), 'aprobada', 'rechazada'
 * o null. `soloCanje`: sólo las que cambian si el producto canjea puntos.
 * Cada una: `{ id, product_id, producto, principio_activo, categoria_id,
 * categoria, categoria_actual, confianza, motivo, estado, cambia_canje,
 * canjea_despues, created_at, revisado_at }`. Devuelve `{ propuestas, error }`.
 */
export async function listarPropuestasDeCategoria({ estado = 'pendiente', categoriaId = null, soloCanje = false } = {}) {
    const { data, error } = await supabase.rpc('categoria_propuestas_lista', {
        p_estado: estado, p_categoria: Number(categoriaId) > 0 ? Number(categoriaId) : null, p_solo_canje: !!soloCanje,
    });
    if (error) return { propuestas: [], error: error.message };
    return { propuestas: Array.isArray(data) ? data : [], error: null };
}

/**
 * Aprueba o rechaza en bloque (hasta 1000). Al aprobar, `categoriaId` corrige
 * la categoría propuesta. Si alguna cambia el canje de puntos, la base frena
 * hasta que llegue `confirmarCanje: true`. Devuelve `{ decididas, error }`.
 */
export async function decidirPropuestasDeCategoria(ids, estado, { categoriaId = null, confirmarCanje = false } = {}) {
    const { data, error } = /** @type {{ data: { decididas?: number } | null, error: any }} */ (
        await supabase.rpc('categoria_propuesta_decidir', {
        p_ids: (ids || []).map(Number), p_estado: estado,
        p_categoria: Number(categoriaId) > 0 ? Number(categoriaId) : null, p_confirmar_canje: !!confirmarCanje,
    }));
    if (error) return { decididas: 0, error: error.message };
    return { decididas: Number(data?.decididas ?? 0), error: null };
}
