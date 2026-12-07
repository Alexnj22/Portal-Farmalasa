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
