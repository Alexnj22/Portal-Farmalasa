// En qué va cada sucursal que administración puede cambiar. Quién las ve y qué
// puede hacer lo decide la base: al resto le llega la lista vacía.
import { supabase } from '../supabaseClient';
import { mensajeAmigable } from '../utils/errorMessages';
import { BRANCH_A_ERP, ERP_NAMES } from '../constants/erp';

const ERRORES = {
    SIN_PERMISO: 'No tienes permiso para esto.',
    FALTA_MOTIVO: 'Escribe el motivo.',
    INVENTARIO_SIN_APROBAR: 'El inventario de esta sucursal no está aprobado.',
    SUCURSAL_SIN_ACTIVAR: 'Esta sucursal ya estaba apagada.',
};
const enPalabras = (error) => ERRORES[Object.keys(ERRORES).find((k) => String(error?.message ?? '').includes(k))] ?? mensajeAmigable(error);

/** La función aún puede no existir: eso no es una falla. */
export async function leerAjustesDeSucursal() {
    const { data, error } = await supabase.rpc(/** @type {any} */ ('sucursales_ajustes'));
    if (error?.code === 'PGRST202') return { data: [], error: null };
    if (error) {
        mensajeAmigable(error); // la anota; el aviso dice qué fue lo que no se leyó
        return { data: [], error: 'No se pudo leer si las sucursales reciben pedidos.' };
    }
    return { data: /** @type {any[]} */ (/** @type {any} */ (data) ?? []), error: null };
}

/** Las dos devuelven `{ error, detalle }`: `error` en palabras, `null` si salió bien. */
export async function reintentarSucursal(branchId) {
    const { data, error } = await supabase.rpc(/** @type {any} */ ('sucursal_ajustes_reintentar'), /** @type {any} */ ({ p_branch: branchId }));
    if (error) return { error: enPalabras(error) };
    return { error: /** @type {any} */ (data)?.ok ? null : 'No se pudo completar. Intenta de nuevo o avisa a Soporte.' };
}

export async function apagarSucursal(branchId, motivo) {
    const { data, error } = await supabase.rpc(/** @type {any} */ ('sucursal_ajustes_quitar'), /** @type {any} */ ({ p_branch: branchId, p_motivo: motivo }));
    if (error) return { error: enPalabras(error) };
    const n = Number(/** @type {any} */ (data)?.bodega_por_revisar ?? 0);
    return { error: null, detalle: n > 0 ? `La sucursal quedó apagada. Revisa ${n} ${n === 1 ? 'producto' : 'productos'} en el Mín/Máx de Bodega.` : null };
}

/**
 * Cómo se llama una sucursal en un papel que se entrega. Manda el nombre que da
 * la base; si no trae uno, va `nombre`. Lanza si no se pudo leer: un carné con
 * el nombre equivocado no sirve.
 */
export async function nombreDeSucursalEnPapel(branchId, nombre = '', tipo = '') {
    const id = Number(branchId) || 0;
    const conocido = ERP_NAMES[BRANCH_A_ERP[id]];
    if (conocido) return conocido;
    if (!id || (tipo && tipo !== 'FARMACIA')) return nombre;
    const { data, error } = await leerAjustesDeSucursal();
    if (error) throw Object.assign(new Error('No se pudo leer el nombre de la sucursal. Intenta de nuevo.'), { userFacing: true });
    return data.find((f) => Number(f.branch_id) === id)?.nombre || nombre;
}
