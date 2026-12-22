import { supabase } from '../supabaseClient';

// ═══════════════════════════════════════════════════════════════════════════
// Las promociones de hoy en la venta (ola de la venta, 11; usuario 2026-12-12):
// la tira «En promoción hoy» y la marca en el buscador. El texto corto
// («2x1 $25.00», «Combo con …», «Regalo con …») lo arma la base en un solo
// sitio (`promocion_texto_corto`); la pantalla no lo compone. Ninguna función
// lanza.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Una promoción de hoy, como la devuelve `preventa_promociones`.
 * @typedef {{ product_id: number, texto_corto: string, tipo: string, fin: string|null, imagen_path: string|null }} PromocionDeHoy
 */

/**
 * La tira: las promociones de hoy de la sucursal, también las que no hay ahí
 * (`existencia: 0`, para pedirlas). Primero lo que hay, por lo que más se
 * vendió ahí en 30 días; después lo que no. Cada una: `{ product_id, nombre,
 * foto, precio, promocion_id, promocion, tipo, texto_corto, requiere_product_id,
 * requiere, inicio, fin, existencia, vendido, titulo, imagen_path, acento,
 * imagen_url }`. `titulo`, `acento` e `imagen_url` salen de la oferta publicada
 * de la app (la foto, firmada por una hora); sin oferta, `titulo` es el texto
 * corto y `acento` es null. Devuelve `{ promociones, error, errorFotos }`.
 */
export async function promocionesDeHoy(branchId) {
    if (!branchId) return { promociones: [], error: null };
    const { data, error } = /** @type {{ data: PromocionDeHoy[] | null, error: any }} */ (
        await supabase.rpc('preventa_promociones', { p_branch: Number(branchId), p_productos: null }));
    if (error) return { promociones: [], error: error.message };
    const filas = Array.isArray(data) ? data : [];
    // La foto de la oferta publicada (bucket privado): quien vende sólo puede
    // firmar las publicadas y vigentes (policy `ofertas_clientes_obj_select_publicada`).
    const rutas = [...new Set(filas.map(f => f.imagen_path).filter(Boolean))];
    const porRuta = new Map();
    let errorFotos = null;
    if (rutas.length) {
        const { data: firmadas, error: errFirma } = await supabase.storage.from('ofertas-clientes').createSignedUrls(rutas, 3600);
        if (errFirma) errorFotos = errFirma.message;
        for (const f of firmadas || []) if (f?.signedUrl && !f.error) porRuta.set(f.path, f.signedUrl);
    }
    // Sin foto firmada la tarjeta sale igual, con su título: la lista no falla,
    // pero `errorFotos` dice por qué no hay foto.
    return { promociones: filas.map(f => ({ ...f, imagen_url: f.imagen_path ? porRuta.get(f.imagen_path) ?? null : null })), error: null, errorFotos };
}

/**
 * Para el buscador: qué productos (hasta 200) tienen promoción hoy, haya o no
 * existencia. Con varias, manda la que vence primero; `todas` trae la lista.
 * Devuelve `{ porProducto: Map<id, { texto_corto, tipo, fin, todas }>, error }`.
 */
export async function promocionesDeProductos(branchId, ids) {
    const lista = [...new Set((ids || []).map(Number).filter(n => n > 0))].slice(0, 200);
    if (!branchId || !lista.length) return { porProducto: new Map(), error: null };
    const { data, error } = /** @type {{ data: PromocionDeHoy[] | null, error: any }} */ (
        await supabase.rpc('preventa_promociones', { p_branch: Number(branchId), p_productos: lista }));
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

/**
 * El panel «Para ofrecer» de la venta, de la sucursal. Pedirlo al abrir la
 * venta (con una caché corta), no en cada cambio: mide ~60–75 ms.
 *   corto_vence: `[{ product_id, nombre, foto, existencia, vence, lote }]`,
 *     los lotes que vencen pronto (la misma ventana que el Hoy del mostrador).
 *   a_desplazar: `[{ product_id, nombre, foto, existencia, maximo, dias_sin_venta,
 *     exceso }]`, sobre el MÁX o sin ventas en 60 días (`dias_sin_venta` null =
 *     más de 60). La existencia va en unidades.
 *   mas_vendido: `[{ product_id, nombre, foto, existencia, vendido, ventas,
 *     de_hoy }]`, para la venta vacía: lo de hoy con existencia y, si hoy da
 *     menos de 12, completado con los últimos 7 días (`de_hoy: false`). Misma
 *     regla que «Lo más vendido hoy» del Hoy (`sala_mas_vendido`).
 * Devuelve `{ corto_vence, a_desplazar, mas_vendido, error }`.
 */
export async function paraOfrecer(branchId) {
    const vacio = { corto_vence: [], a_desplazar: [], mas_vendido: [] };
    if (!branchId) return { ...vacio, error: null };
    const { data, error } = /** @type {{ data: { corto_vence?: object[], a_desplazar?: object[], mas_vendido?: object[] } | null, error: any }} */ (
        await supabase.rpc('preventa_para_ofrecer', { p_branch: Number(branchId) }));
    if (error) return { ...vacio, error: error.message };
    return {
        corto_vence: Array.isArray(data?.corto_vence) ? data.corto_vence : [],
        a_desplazar: Array.isArray(data?.a_desplazar) ? data.a_desplazar : [],
        mas_vendido: Array.isArray(data?.mas_vendido) ? data.mas_vendido : [],
        error: null,
    };
}
