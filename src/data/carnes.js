// El carné de PLÁSTICO de una persona: darle uno nuevo y saber quién no lo ha
// estrenado. Quién puede y cuándo cambia lo decide la base (`carne_nuevo`,
// `carne_apagar_anterior`); ella también lo anota en la bitácora.
import { supabase } from '../supabaseClient';

/**
 * Un carné nuevo. El anterior sigue sirviendo hasta que la persona use éste.
 * `clave`: una por operación; repetir el envío con la misma da el mismo carné.
 * @returns {Promise<{valor: string}>}
 */
export async function carneNuevo(employeeId, clave) {
    const { data, error } = await supabase.rpc(/** @type {any} */ ('carne_nuevo'), { p_employee_id: employeeId, p_clave: clave });
    if (error) throw error;
    return /** @type {any} */ (data);
}

/** El anterior deja de servir ya: para uno perdido o robado. */
export async function apagarCarneAnterior(employeeId) {
    const { data, error } = await supabase.rpc(/** @type {any} */ ('carne_apagar_anterior'), { p_employee_id: employeeId });
    if (error) throw error;
    return /** @type {any} */ (data);
}

/** Quién tiene un carné nuevo sin estrenar: `[{ employee_id, desde }]`. Lanza si no se pudo leer. */
export async function fetchCarnesSinEstrenar() {
    const { data, error } = await supabase.rpc(/** @type {any} */ ('carnes_sin_estrenar'));
    if (error) throw error;
    return /** @type {{ employee_id: string, desde: string }[]} */ (/** @type {any} */ (data) || []);
}
