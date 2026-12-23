// Las cuentas de la app de clientes con el DUI sin ver y la confirmación que
// hace la sucursal (2026-12-22). Qué se dice y qué se valida: `utils/duiVisto.js`.
import { supabase } from '../supabaseClient';
import { mensajeAmigable } from '../utils/errorMessages';

const ERRORES = {
    FORBIDDEN: 'No tienes permiso para confirmar el DUI. Pídelo al jefe de sucursal.',
    FALTA_TELEFONO: 'Di si el teléfono es suyo.',
    TELEFONO_INVALIDO: 'Son 8 dígitos y empieza en 2, 6 o 7. No puede ser el mismo.',
    TELEFONO_COMPARTIDO: 'Ese teléfono lo usan varios clientes. Pídele otro.',
    VENTA_EN_CURSO: 'Tiene una preventa sin cobrar. Cóbrala o anúlala y vuelve a intentar.',
    PEDIDO_NO_ES_DEL_CLIENTE: 'Esa reserva es de otro cliente. Actualiza la lista.',
    NO_ESTA_POR_CONFIRMAR: 'Este cliente ya no tiene el DUI por confirmar. Actualiza la pantalla.',
};

export function mensajeDeDuiVisto(err) {
    const codigo = Object.keys(ERRORES).find((c) => String(err?.message ?? '').includes(c));
    return codigo ? ERRORES[codigo] : mensajeAmigable(err, 'No se pudo confirmar. Intenta de nuevo.');
}

const CAMPOS = 'customer_id, estado, dui_declarado, telefono';
// La tabla y la función entran a `types/database.ts` cuando estén en producción
// (`npm run tipos:base`); ahí sobra este cast.
const base = /** @type {any} */ (supabase);

/**
 * Las cuentas con marca de estos clientes: `{ [customer_id]: { customer_id,
 * estado, dui_declarado, telefono } }`. Sólo las que falta ver o revisar.
 * `customer_id` es la llave de la tabla y se piden por página: caben en una
 * respuesta.
 */
export async function fetchCuentasPorConfirmar(ids) {
    const lista = [...new Set((ids || []).filter((x) => x != null).map(Number))].slice(0, 200);
    if (!lista.length) return {};
    const { data, error } = await base.from('app_cuentas_por_confirmar').select(CAMPOS)
        .in('customer_id', lista).in('estado', ['por_confirmar', 'por_revisar']);
    if (error) throw error;
    return Object.fromEntries((data || []).map((c) => [c.customer_id, c]));
}

/** La de un cliente en cualquier estado, o `null` si no la tiene. */
export async function fetchCuentaPorConfirmar(customerId) {
    const { data, error } = await base.from('app_cuentas_por_confirmar').select(CAMPOS)
        .eq('customer_id', Number(customerId)).maybeSingle();
    if (error) throw error;
    return data ?? null;
}

/**
 * La sucursal vio el DUI. `en`: 'entrega' (con su `pedido`), 'ficha' o 'canje'.
 * Si el teléfono no es suyo, `customer_id` de la respuesta es OTRO cliente: el
 * de la persona que está enfrente. La base anota la bitácora.
 */
export async function confirmarDuiVisto({ customerId, en, telefonoEsSuyo, telefonoNuevo = null, pedido = null }) {
    const { data, error } = await base.rpc('cliente_dui_visto', {
        p_customer_id: Number(customerId), p_en: en, p_telefono_es_suyo: telefonoEsSuyo,
        p_telefono_nuevo: telefonoEsSuyo ? null : String(telefonoNuevo ?? '').replace(/\D/g, '').slice(-8),
        p_pedido: en === 'entrega' ? pedido : null,
    });
    if (error) throw error;
    return data;
}
