/**
 * Histórico de ventas y compras, sólo de consulta. Vive en las tablas
 * `historico_*` y quién lo puede leer lo decide la base.
 */
import { supabase } from '../supabaseClient';
import { mensajeAmigable } from '../utils/errorMessages';

const leer = async (fn, args) => {
    const { data, error } = await supabase.rpc(fn, args);
    return { data: data ?? null, error };
};

/** Los históricos que puede ver quien pregunta. A quien no le toca, la base no le da ninguno. */
export async function leerHistoricos() {
    const { data, error } = await supabase.from('historico_sucursal').select('branch_id, nombre').order('nombre');
    return { data: (data || []).map((s) => ({ id: s.branch_id, nombre: s.nombre })), error };
}

export const leerVentasHistoricas = ({ branchId, fini, ffin, texto, orden, asc, limite, salto }) =>
    leer('historico_ventas_lista', { p_branch: branchId, p_fini: fini, p_ffin: ffin, p_texto: texto || null, p_orden: orden, p_asc: asc, p_limite: limite, p_salto: salto });
export const leerResumenHistorico = (branchId, fini, ffin) => leer('historico_ventas_resumen', { p_branch: branchId, p_fini: fini, p_ffin: ffin });
export const leerVentaHistorica = (id) => leer('historico_venta_detalle', { p_venta: id });
export const leerVendedoresHistoricos = (branchId, fini, ffin) => leer('historico_ventas_vendedores', { p_branch: branchId, p_fini: fini, p_ffin: ffin });
export const leerProductosHistoricos = (branchId, fini, ffin) => leer('historico_ventas_productos', { p_branch: branchId, p_fini: fini, p_ffin: ffin });

export const leerComprasHistoricas = ({ branchId, fini, ffin, texto, proveedor, limite, salto }) =>
    leer('historico_compras_lista', { p_branch: branchId, p_fini: fini, p_ffin: ffin, p_texto: texto || null, p_proveedor: proveedor || null, p_limite: limite, p_salto: salto });
export const leerCompraHistorica = (branchId, compra) => leer('historico_compra_detalle', { p_branch: branchId, p_compra: compra });
export const leerProductosComprados = ({ branchId, texto, limite, salto }) =>
    leer('historico_compras_productos', { p_branch: branchId, p_texto: texto || null, p_limite: limite, p_salto: salto });
/** Las que se revisan en la tabla de Mín/Máx: `[{ erp, branch_id, nombre, por_agregar }]`. */
export const leerSalasExtraDeMinMax = () => leer('minmax_salas_extra');

/** Cuántos días con venta propia lleva: los que vienen después de su histórico. `null`: no se pudo leer. */
export async function contarDiasDeVentaPropia(branchId) {
    const h = await supabase.from('historico_sucursal').select('ultima_venta').eq('branch_id', branchId).maybeSingle();
    if (h.error) { mensajeAmigable(h.error); return null; }
    let q = supabase.from('sales_daily_stats').select('date', { count: 'exact', head: true }).eq('branch_id', branchId).gt('count_valid', 0);
    if (h.data?.ultima_venta) q = q.gt('date', h.data.ultima_venta);
    const { count, error } = await q;
    if (error) { mensajeAmigable(error); return null; }
    return count ?? null;
}
export const leerMinMaxHistorico = () => leer('historico_minmax_lista');
/** Cada producto del histórico, con su último proveedor y su última compra. */
export const leerProductosDelHistorico = () => leer('historico_productos_lista');

// ── Lo que se liga con el catálogo ──────────────────────────────────────────
export const leerProductoHistorico = (id) => leer('historico_producto_detalle', { p_id: id });

/**
 * Liga un producto con uno del catálogo. Sin `productId` queda «Sin producto».
 * `equivalente`: no es el mismo, sólo suma a su Mín/Máx. La base lo anota.
 */
export const ligarProductoHistorico = (id, productId, factor, equivalente = false) =>
    leer('historico_ligar', { p_id: id, p_product_id: productId ?? null, p_factor: productId ? factor : null, p_equivalente: !!productId && equivalente });

/** Corrige el Mín/Máx calculado; sin números vuelve el calculado. La base lo anota. */
export const corregirMinMaxHistorico = (id, min, max) => leer('historico_minmax_corregir', { p_id: id, p_min: min, p_max: max });
