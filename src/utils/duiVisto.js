/**
 * «DUI visto» (2026-12-22): quien se registra en la app de clientes queda con
 * la cuenta limitada hasta que una sucursal ve su DUI. Lo que se dice y lo que
 * se valida, una sola vez para el portal y la app del personal.
 *
 * `estado` de la cuenta: `por_confirmar` (falta ver el DUI), `por_revisar` (se
 * vio, pero ese DUI ya es de otro cliente), `confirmada` y `ajena` (la cuenta
 * se quedó con el teléfono de otra persona). Las dos últimas no llevan marca.
 */
const MARCAS = {
    por_confirmar: { label: 'DUI por confirmar', variant: 'warning' },
    por_revisar: { label: 'DUI por revisar', variant: 'warning' },
};

/** La marca que lleva el cliente, o `null`. */
export const marcaDeCuenta = (cuenta) => MARCAS[cuenta?.estado] ?? null;

export const duiPorConfirmar = (cuenta) => cuenta?.estado === 'por_confirmar';

/** Por qué no se puede confirmar esta cuenta. Vacío si se puede. */
export function porQueNoSeConfirma(cuenta) {
    if (duiPorConfirmar(cuenta)) return '';
    if (cuenta?.estado === 'por_revisar') return 'Ya se vio su DUI, y es de otro cliente. Se resuelve en Clientes, Por revisar. Mientras tanto no canjea puntos.';
    if (cuenta?.estado === 'ajena') return 'Esta cuenta quedó con el teléfono de otra persona y no canjea puntos. Busca al cliente por su DUI.';
    return 'Este cliente ya no tiene el DUI por confirmar. Actualiza la pantalla.';
}

/** La cuenta por confirmar de una reserva (`cuenta_por_confirmar`), o `null`. */
export const cuentaDeReserva = (r) => (r?.cuenta_por_confirmar?.customer_id ? r.cuenta_por_confirmar : null);

/** El aviso del detalle de una reserva. Sin permiso no se nombra un botón que no se ve. */
export const avisoDeReserva = (puedeVerDui) => (puedeVerDui
    ? 'DUI por confirmar. Al entregar, pide su DUI y confírmalo con «DUI visto».'
    : 'DUI por confirmar. Se confirma al entregar.');

/**
 * El cliente al que pasó la persona cuando el teléfono no era suyo, o `null` si
 * sigue siendo el mismo. La cuenta anterior ya no es suya: una venta abierta
 * tiene que cambiar a éste.
 */
export function clienteTrasElDui(r, actual) {
    const otro = Number(r?.customer_id) || null;
    return otro && otro !== Number(actual) ? otro : null;
}

/** Con qué se confirma desde una reserva: «entrega» exige el pedido. */
export const lugarDeReserva = (r) => (r?.pedido ? { en: 'entrega', pedido: r.pedido } : { en: 'ficha', pedido: null });

const digitos = (t) => String(t ?? '').replace(/\D/g, '');

/** `959000014` → `95900001-4`. */
export function duiLegible(dui) {
    const d = digitos(dui);
    return d.length === 9 ? `${d.slice(0, 8)}-${d.slice(8)}` : String(dui ?? '');
}

/** `79590001` → `7959-0001`. */
export function telefonoLegible(tel) {
    const d = digitos(tel).slice(-8);
    return d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4)}` : String(tel ?? '');
}

/**
 * Qué está mal en el teléfono que se escribe cuando el declarado no es suyo.
 * Vacío si sirve. Es la misma regla de la base: 8 dígitos que empiezan en 2, 6
 * o 7, y distinto del que ya se dijo que no es.
 */
export function errorDeTelefonoNuevo(texto, declarado) {
    let d = digitos(texto);
    if (d.length === 11 && d.startsWith('503')) d = d.slice(3);
    if (!d) return 'Escribe su teléfono.';
    if (!/^[267]\d{7}$/.test(d)) return 'Son 8 dígitos y empieza en 2, 6 o 7.';
    if (d === digitos(declarado).slice(-8)) return 'Es el mismo de arriba.';
    return '';
}

/**
 * Lo que se le dice a quien atiende según lo que respondió la base.
 * @param {any} r
 * @param {{ en?: string }} [donde]
 */
export function resultadoDeDuiVisto(r, { en } = {}) {
    if (r?.ya) {
        return r.estado !== 'confirmada'
            ? { tipo: 'warning', titulo: 'Ya se había visto', texto: porQueNoSeConfirma(r) }
            : { tipo: 'info', titulo: 'Ya estaba resuelto', texto: 'Otra persona ya vio su DUI.' };
    }
    if (r?.estado === 'ajena') {
        const reserva = en === 'entrega' ? ' La reserva se entrega con su código.' : '';
        return r.por_revisar
            ? { tipo: 'warning', titulo: 'Falta revisar', texto: `Ese DUI ya es de otro cliente. Si no puede entrar con su número, corrige su teléfono en Clientes.${reserva}` }
            : { tipo: 'success', titulo: 'DUI confirmado', texto: `Ahora puede entrar con su número.${reserva}` };
    }
    if (r?.estado === 'por_revisar') {
        return { tipo: 'warning', titulo: 'Falta revisar', texto: 'Ese DUI ya es de otro cliente. Quedó en Clientes, Por revisar.' };
    }
    return { tipo: 'success', titulo: 'DUI confirmado', texto: 'Dile que entre otra vez a la app para ver y canjear sus puntos.' };
}
