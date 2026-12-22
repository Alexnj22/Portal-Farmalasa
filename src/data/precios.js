// Precios desde el portal (2026-12-07). Todo pasa por la función
// `precios-catalogo`: la regla y la validación de pérdidas viven en el
// servidor (`supabase/functions/_shared/precios.ts`), así la pantalla nunca
// tiene una copia que se desincronice.
import { supabase } from '../supabaseClient';
import { fetchLaboratoriosBasic } from './laboratorios';

/** Llama a la función y devuelve `{ data, error }`; el error trae el cuerpo si lo hay. */
async function llamar(cuerpo) {
    const { data, error } = await supabase.functions.invoke('precios-catalogo', { body: cuerpo });
    if (!error) return { data, error: null };
    let detalle = null;
    try { detalle = await error.context.json(); } catch { /* sin cuerpo */ }
    // Sin respuesta del servidor (red caída), el mensaje de la librería está en
    // inglés y no dice nada útil a quien lo lee.
    return { data: detalle, error: detalle?.error ?? 'No se pudo conectar. Revisa la conexión e intenta de nuevo.' };
}

/** Presentaciones, reglas, lo que falta escribir y los avisos de un producto. */
export const verPrecios = (productId) => llamar({ accion: 'ver', product_id: productId });

/** Cómo quedarían los precios, sin guardar. `cambios: [{ id_presentacion, regular, manuales }]`. */
export const vistaPreviaPrecios = (productId, cambios) =>
    llamar({ accion: 'vista_previa', product_id: productId, cambios });

/** Guarda los precios. Si alguno deja pérdida, no guarda y lo dice. */
export const guardarPrecios = (productId, cambios) =>
    llamar({ accion: 'guardar', product_id: productId, cambios });

/**
 * La regla de un laboratorio o de un producto: `{ laboratorio_id }` o
 * `{ product_id }`, más los porcentajes. Sin `aplicar` sólo cuenta qué pasaría.
 */
export const reglaDePrecios = (dueno, regla, aplicar = false) =>
    llamar({ accion: 'regla', ...dueno, regla, aplicar });

/** La regla guardada de un laboratorio (o null). */
export async function reglaDeLaboratorio(laboratorioId) {
    const { data, error } = await supabase.from('precio_reglas')
        .select('descuento_1, vip, clinica, mayoreo, premium, updated_at')
        .eq('laboratorio_id', laboratorioId).maybeSingle();
    if (error) throw new Error(error.message);
    return data;
}

/** Los laboratorios para elegir. */
export async function laboratoriosParaReglas() {
    const { data, error } = await fetchLaboratoriosBasic();
    if (error) throw new Error(error.message ?? String(error));
    return data ?? [];
}

/** Los cambios de precio de un producto, el más nuevo primero. */
export async function historialDePrecios(productId) {
    const { data, error } = await supabase.from('precio_cambios')
        .select('id, id_presentacion, lista, antes, despues, origen, created_at, erp_aplica, erp_enviado_at, erp_error, empleado_id')
        .eq('product_id', productId).order('id', { ascending: false }).limit(60);
    if (error) throw new Error(error.message);
    return data ?? [];
}

/** Los precios de una presentación, en el orden en que se leen. */
export const PRECIOS_DE_VENTA = [['vineta', 'Regular'], ['descuento_1', 'Público'], ['vip', 'Preferente'], ['clinica', 'Mayoreo'], ['mayoreo', 'Mayoreo Plus']];

/** Por qué un precio está en la lista por revisar. */
export const MOTIVO_PRECIO = {
    bajo_costo: 'Un precio bajo el costo',
    en_cero: 'Un precio en $0',
    publico_sobre_regular: 'El Público pasa del Regular',
    no_sigue_porcentaje: 'No sigue su porcentaje',
    regular_solo: 'Sólo cambió el Regular',
    distinto_a_su_igual: 'Distinto a su presentación igual',
};

const textoDePrecios = (error, ver) => {
    if (error.code === '42501' || /FORBIDDEN/.test(error.message || '')) {
        return ver ? 'No tienes permiso para ver los precios.' : 'No tienes permiso para cambiar los precios.';
    }
    return 'No se pudo completar. Intenta de nuevo.';
};

/** Los precios que alguien tiene que mirar, una fila por presentación. */
export async function leerPreciosPorRevisar() {
    const { data, error } = await supabase.rpc('get_precios_por_revisar');
    if (error) {
        console.error('[precios] get_precios_por_revisar:', error.message);
        return { data: null, error: textoDePrecios(error, true) };
    }
    return { data: data ?? [], error: null };
}

/** Marca un producto para que sus precios nunca se recalculen solos, o quita la marca. */
export async function marcarPreciosAMano(productId, aMano) {
    const { error } = await supabase.rpc('precio_marcar_a_mano', { p_product_id: productId, p_a_mano: aMano });
    if (error) {
        console.error('[precios] precio_marcar_a_mano:', error.message);
        return { ok: false, error: textoDePrecios(error, false) };
    }
    return { ok: true, error: null };
}

/** Un producto con todas sus presentaciones por revisar, en el orden que llega. */
export function agruparPreciosPorRevisar(filas) {
    const m = new Map();
    for (const f of filas) {
        if (!m.has(f.product_id)) m.set(f.product_id, { product_id: f.product_id, nombre: f.nombre, presentaciones: [] });
        m.get(f.product_id).presentaciones.push(f);
    }
    return [...m.values()];
}
