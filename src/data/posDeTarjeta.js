// Los POS con que cada sucursal cobra con tarjeta (`caja_terminales_pos`, uso
// «tarjeta»). Los agrega y los quita quien administra Mantenimiento; los del
// corresponsal no se tocan desde aquí.
import { supabase } from '../supabaseClient';

/** Todos, de todas las sucursales. Nunca lanza. */
export async function fetchPosDeTarjeta() {
    const { data, error } = await supabase.from('caja_terminales_pos')
        .select('id, terminal, entidad, branch_id').eq('uso', 'tarjeta').order('entidad').order('terminal').limit(200);
    return { pos: data ?? [], error: error ?? null };
}

export function agregarPosDeTarjeta(branchId, terminal, entidad) {
    return supabase.rpc('agregar_pos_de_tarjeta', { p_branch_id: Number(branchId), p_terminal: String(terminal ?? '').trim(), p_entidad: entidad });
}

export function quitarPosDeTarjeta(id) {
    return supabase.rpc('quitar_pos_de_tarjeta', { p_id: Number(id) });
}
