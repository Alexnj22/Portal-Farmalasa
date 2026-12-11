// El cobro desde el portal, encendido por sucursal (lista de la 3.0, punto 4,
// 2026-12-11). Cada sucursal de venta tiene su fila en
// `cobro_kiosco_sucursales`; apagada, el kiosco arma y revisa la venta pero no
// la cobra. El interruptor lo mueve quien administra Mantenimiento y queda en
// la bitácora (`set_cobro_kiosco_encendido`).
import { supabase } from '../supabaseClient';

/** Cada sucursal con su interruptor y lo que el cobro necesita. Nunca lanza. */
export async function fetchCobroPorSucursal() {
    const { data, error } = await supabase.rpc('get_cobro_kiosco_estado');
    return { sucursales: Array.isArray(data) ? data : [], error: error ?? null };
}

export function setCobroEncendido(branchId, encendido, motivo = null) {
    return supabase.rpc('set_cobro_kiosco_encendido', {
        p_branch_id: Number(branchId), p_encendido: Boolean(encendido), p_motivo: motivo || null,
    });
}
