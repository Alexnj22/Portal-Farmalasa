import { supabase } from '../supabaseClient';

// ═══════════════════════════════════════════════════════════════════════════
// Las promociones de hoy en la venta (ola de la venta, 11; usuario 2026-12-12):
// la tira «En promoción hoy» y la marca en el buscador. El texto corto
// («2x1 $25.00», «Combo con …», «Regalo con …») lo arma la base en un solo
// sitio (`promocion_texto_corto`); la pantalla no lo compone. Ninguna función
// lanza.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * La tira: las promociones de hoy con existencia en la sucursal, por lo que
 * más se vendió ahí en 30 días. Cada una: `{ product_id, nombre, foto, precio,
 * promocion_id, promocion, tipo, texto_corto, requiere_product_id, requiere,
 * fin, existencia, vendido }`. Devuelve `{ promociones, error }`.
 */
export async function promocionesDeHoy(branchId) {
    if (!branchId) return { promociones: [], error: null };
    const { data, error } = await supabase.rpc('preventa_promociones', { p_branch: Number(branchId), p_productos: null });
    if (error) return { promociones: [], error: error.message };
    return { promociones: Array.isArray(data) ? data : [], error: null };
}

/**
 * Para el buscador: qué productos (hasta 200) tienen promoción hoy, haya o no
 * existencia. Con varias, manda la que vence primero; `todas` trae la lista.
 * Devuelve `{ porProducto: Map<id, { texto_corto, tipo, fin, todas }>, error }`.
 */
export async function promocionesDeProductos(branchId, ids) {
    const lista = [...new Set((ids || []).map(Number).filter(n => n > 0))].slice(0, 200);
    if (!branchId || !lista.length) return { porProducto: new Map(), error: null };
    const { data, error } = await supabase.rpc('preventa_promociones', { p_branch: Number(branchId), p_productos: lista });
    if (error) return { porProducto: new Map(), error: error.message };
    const porProducto = new Map();
    for (const p of (Array.isArray(data) ? data : [])) {
        const previa = porProducto.get(p.product_id);
        const todas = [...(previa?.todas || []), p];
        const primera = todas.reduce((a, b) => (String(b.fin || '9999') < String(a.fin || '9999') ? b : a));
        porProducto.set(p.product_id, { texto_corto: primera.texto_corto, tipo: primera.tipo, fin: primera.fin, todas });
    }
    return { porProducto, error: null };
}
