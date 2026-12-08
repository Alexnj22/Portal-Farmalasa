import { supabase } from '../supabaseClient';

/**
 * Los lotes por vencer o bloqueados, por sucursal (paso 7 de lotes). La base
 * devuelve un solo JSON (no se trunca en 1000). `erpSucursal` null = todas.
 */
export async function fetchVencimientos(erpSucursal = null, meses = 7) {
    const { data, error } = await supabase.rpc('vencimientos_json', {
        p_erp_sucursal: erpSucursal == null ? null : Number(erpSucursal),
        p_meses: meses,
    });
    if (error) throw error;
    return Array.isArray(data) ? data : [];
}

/** Bloquear (con motivo) o desbloquear un lote. La base decide el permiso. */
export async function bloquearLote(loteId, bloquear, motivo = null) {
    const { data, error } = await supabase.rpc('lote_bloquear', {
        p_lote_id: Number(loteId), p_bloquear: !!bloquear, p_motivo: motivo,
    });
    if (error) throw error;
    return data;
}
