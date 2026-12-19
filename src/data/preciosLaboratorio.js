/**
 * Precios por laboratorio: la regla de cada laboratorio, las excepciones por
 * producto, el margen mínimo y su historial.
 *
 * Contrato: migración `20261219180211_precios_por_laboratorio_base`. Ver =
 * permiso `productos`; confirmar excepciones y cambiar el margen =
 * `productos_editar_precios`. El ajuste para competir usa
 * `precios_ajuste_competencia`. Confirmar la regla de un laboratorio o alinear
 * una excepción sigue por `precios-catalogo` (`regla`, con vista previa).
 *
 * El margen mínimo SÓLO AVISA. Bajo el costo sigue frenando, en
 * `precios-catalogo`.
 *
 * Las lecturas devuelven `{ data, error }`; las escrituras `{ ok, error }` y
 * nunca lanzan: `error` es un texto listo para mostrar.
 */
import { supabase } from '../supabaseClient';
import { fetchAllRows } from '../utils/supabaseUtils';

function textoDeError(error, ver) {
    if (!error) return null;
    if (error.code === '42501' || /FORBIDDEN/.test(error.message || '')) {
        return ver ? 'No tienes permiso para ver los precios.' : 'No tienes permiso para cambiar los precios.';
    }
    return 'No se pudo completar. Intenta de nuevo.';
}

/**
 * Por laboratorio: la regla más común de sus productos en cada nivel
 * (`propuesta[nivel] = { valor, siguen }`), cuántos están por revisar o
 * confirmados, y la regla del laboratorio si ya existe (`regla` o null).
 * @param {number|null} [laboratorioId] sin él, todos.
 */
export async function leerPropuestaPorLaboratorio(laboratorioId = null) {
    const { data, error } = await supabase.rpc('precio_regla_propuesta', { p_laboratorio_id: laboratorioId });
    if (error) {
        console.error('[preciosLaboratorio] precio_regla_propuesta:', error.message);
        return { data: null, error: textoDeError(error, true) };
    }
    return { data: data ?? [], error: null };
}

/**
 * Las excepciones (reglas por producto) de un laboratorio, con su estado y
 * motivo. Un laboratorio grande pasa de 1000 productos: va paginado.
 * @param {number} laboratorioId
 * @param {'por_revisar'|'confirmada'|null} [estado]
 */
export async function leerExcepciones(laboratorioId, estado = null) {
    const data = await fetchAllRows(() => {
        let q = supabase.from('precio_reglas')
            .select('id, product_id, descuento_1, vip, clinica, mayoreo, premium, excepcion_estado, motivo, updated_at, products!inner(nombre, laboratorio_id)')
            .eq('products.laboratorio_id', laboratorioId)
            .not('product_id', 'is', null)
            .order('id');
        if (estado) q = q.eq('excepcion_estado', estado);
        return q;
    }, { completo: true });
    // Una lista a medias no se distingue de una completa: sin ella, error.
    if (data === null) return { data: null, error: 'No se pudieron leer las excepciones. Intenta de nuevo.' };
    return { data, error: null };
}

/** El margen mínimo vigente (%), o null si no se pudo leer. */
export async function leerMargenMinimo() {
    const { data, error } = await supabase.from('precios_config').select('margen_minimo, updated_at, actualizado_por').eq('id', 1).maybeSingle();
    if (error) {
        console.error('[preciosLaboratorio] precios_config:', error.message);
        return { data: null, error: textoDeError(error, true) };
    }
    return { data, error: null };
}

/**
 * Historial de quién hizo qué. Filtra por laboratorio o por producto.
 * @param {{ laboratorioId?: number, productId?: number, limite?: number }} f
 */
export async function leerHistorialDePrecios({ laboratorioId, productId, limite = 200 } = {}) {
    let q = supabase.from('precio_reglas_historial')
        .select('id, objeto, objeto_id, laboratorio_id, product_id, accion, antes, despues, motivo, por, created_at')
        .order('created_at', { ascending: false })
        .limit(Math.min(limite, 500));
    if (laboratorioId) q = q.eq('laboratorio_id', laboratorioId);
    if (productId) q = q.eq('product_id', productId);
    const { data, error } = await q;
    if (error) {
        console.error('[preciosLaboratorio] historial:', error.message);
        return { data: null, error: textoDeError(error, true) };
    }
    return { data: data ?? [], error: null };
}

async function escribir(fn, args) {
    try {
        const { data, error } = await supabase.rpc(fn, args);
        if (error) {
            console.error(`[preciosLaboratorio] ${fn}:`, error.message);
            return { ok: false, error: textoDeError(error, false) };
        }
        return data?.ok ? { ok: true, error: null } : { ok: false, error: data?.error ?? 'No se pudo guardar.' };
    } catch (e) {
        console.error(`[preciosLaboratorio] ${fn}:`, e?.message);
        return { ok: false, error: 'No se pudo completar. Intenta de nuevo.' };
    }
}

/** Deja la excepción como confirmada: el producto se queda con su precio. */
export const confirmarExcepcion = (reglaId, motivo) =>
    escribir('precio_excepcion_confirmar', { p_regla_id: reglaId, p_motivo: motivo });

/** Cambia el margen mínimo (0 a 99 %). Sólo avisa, nunca frena. */
export const guardarMargenMinimo = (margen, motivo = null) =>
    escribir('precios_config_guardar', { p_margen_minimo: margen, p_motivo: motivo });
