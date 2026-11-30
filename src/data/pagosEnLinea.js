/* Pagos en línea (n1co): la lista para administración y anularlos.
 *
 * Nació el 2026-11-30. La lista la arma la base (`pagos_en_linea_listar`, que
 * pide el módulo `pagos_en_linea`) y ya trae, por fila, por qué NO se puede
 * anular (`bloqueo`): la regla vive en un solo sitio, `pago_en_linea_bloqueo`.
 * Anular pasa por la edge function `pagos-en-linea`, porque devolver habla con
 * n1co con credenciales que el navegador no tiene. */
import { supabase } from '../supabaseClient';

/** @returns {Promise<{ data: object[], error: Error|null }>} */
export async function fetchPagosEnLinea({ desde, hasta }) {
    const { data, error } = await supabase.rpc('pagos_en_linea_listar', { p_desde: desde, p_hasta: hasta });
    if (error) return { data: [], error };
    return { data: Array.isArray(data) ? data : [], error: null };
}

/** Le pide a la pasarela que devuelva el pago completo. Nunca lanza.
 *  @returns {Promise<{ ok: boolean, error?: string, aviso?: string, monto?: number }>} */
export async function anularPagoEnLinea(pagoId, motivo) {
    try {
        const { data, error } = await supabase.functions.invoke('pagos-en-linea', {
            body: { accion: 'anular', pago_id: pagoId, motivo },
        });
        if (error) {
            // El motivo real viaja en el CUERPO (igual que `pedir` en data/creditos).
            let detalle = '';
            try { detalle = (await error.context?.json?.())?.error ?? ''; } catch { /* sin cuerpo */ }
            return { ok: false, error: detalle || 'No se pudo anular. Intenta de nuevo.' };
        }
        if (!data?.ok) return { ok: false, error: data?.error || 'No se pudo anular.' };
        return { ok: true, aviso: data.aviso ?? null, monto: data.monto ?? null };
    } catch (e) {
        return { ok: false, error: e?.message || 'No se pudo anular.' };
    }
}

export const TIPO_DE_PAGO = {
    pedido: 'Pedido de la app',
    anticipo: 'Enlace de pago',
    creditos: 'Pago de créditos',
};
