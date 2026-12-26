/**
 * La regla de cobrar un crédito: con qué se puede pagar, cuándo un comprobante
 * frena, cómo se reparte un pago entre los créditos del mismo cliente y cuándo
 * el cobro está listo. Vivía dentro de `DialogoAbono`
 * (`views/CuentasPorCobrarView.jsx`); se mudó el 2026-10-02 para que la app del
 * teléfono cobre con la MISMA regla — un abono escribe en el sistema de la caja
 * y no tiene vuelta atrás, así que dos reglas distintas no son una opción.
 */

import { formatMoney } from './formatNumber';

/** Pedir aprobación no es una forma de pago: el cobro se guarda y no se aplica hasta que alguien firme. */
export const APROBACION = 'APROBACION';

/* Las formas que el portal ACEPTA (decisión del usuario, 2-sep): «voucher y
 * recibo quítalo, otro y bitcoin también». Esta lista y la del servidor
 * (`creditos-erp`) son la MISMA lista dicha dos veces y se mueven juntas. */
export const FORMAS_DE_COBRO = ['Efectivo', 'Transferencia', 'Tarjeta', 'Cheque', APROBACION];
export const ROTULO_DE_FORMA = { [APROBACION]: 'Solicitar aprobación' };

/** Con qué se pagó de verdad un cobro que va a aprobación. «Otro» sólo acá. */
export const FORMAS_REALES = ['Transferencia', 'Tarjeta', 'Cheque', 'Otro'];

/** Por qué el lector no dio por bueno un comprobante (`leer-pago-de-credito`). */
export const MOTIVO_DEL_FRENO = {
    NO_ES_COMPROBANTE: 'La foto no muestra un comprobante de pago.',
    ILEGIBLE: 'El comprobante no se lee: la foto está borrosa o cortada.',
    NO_APROBADO: 'Ese voucher salió declinado, así que no acredita ningún pago.',
    OPERACION_NO_APLICADA: 'El comprobante dice que la operación no se aplicó.',
    SIN_MONTO: 'No se pudo leer el monto del comprobante.',
    MONTO_MAYOR_AL_SALDO: 'El comprobante es por más de lo que este cliente debe.',
};

/** Lo que debe el cliente en la sala: la suma de sus créditos (o el saldo de éste, si no se leyeron). */
export function sumaDeSaldos(hermanos, credito) {
    const lista = hermanos?.length ? hermanos : [credito];
    return lista.reduce((t, h) => t + (Number(h.saldo) || 0), 0);
}

/**
 * Reparte un total del crédito abierto hacia los demás, cada uno hasta su
 * saldo, en el orden que vienen (el más viejo primero). Lo que no cabe se queda
 * sin repartir: un pago por más de la deuda no se registra.
 *   → { [id]: '12.50', … }
 */
export function repartoDelMasViejo(total, creditos) {
    let queda = Number(total) || 0;
    const reparto = {};
    for (const h of creditos) {
        if (queda <= 0.004) break;
        const toma = Math.min(queda, Number(h.saldo) || 0);
        if (toma > 0.004) { reparto[h.id] = toma.toFixed(2); queda = Number((queda - toma).toFixed(2)); }
    }
    return reparto;
}

/**
 * El reparto que sale de un comprobante leído: todo al crédito abierto hasta su
 * saldo; si sobra y hay otros créditos, el resto a ellos y se abre el reparto.
 * Si sobra y no hay otros, el abierto queda en su saldo y lo que sobra queda
 * sin aplicar: el cuadre (`estadoDelCobro`) lo dice y no deja cobrar.
 *   → { reparto, repartir }
 */
export function repartoDesdeElComprobante(monto, credito, otros = []) {
    const m = Number(monto);
    const suyo = Math.min(m, Number(credito.saldo) || 0);
    const resto = Number((m - suyo).toFixed(2));
    const reparto = { [credito.id]: (resto > 0.004 ? suyo : m).toFixed(2) };
    if (!(resto > 0.004) || !otros.length) return { reparto, repartir: false };
    return { reparto: { ...reparto, ...repartoDelMasViejo(resto, otros) }, repartir: true };
}

/** Lo que no se pudo leer antes de cobrar, igual en el portal y en la app. */
export const AVISO_SIN_LEER = {
    cuentas: 'No se pudieron leer las otras cuentas del cliente.',
    pos: 'No se pudo leer la lista de POS.',
};

/**
 * ── Un voucher que paga el crédito Y otra venta (2026-11-25) ──────────────
 * Pedido del usuario: «la diferencia es porque se cobró una aplicación de
 * inyección … no se puede cobrar aparte, se hace un solo cobro». Cuando el
 * comprobante pasa de lo que debe el cliente (`deuda`), lo que sobra sobre lo
 * aplicado puede ir a OTRA venta del mismo cobro: la pantalla la encuentra
 * sola (`useVentasParaVoucher`) o quien cobra escribe su número. `otraVenta`
 * es lo que la identifica, sea el id o el número. El servidor comprueba que esa venta existe y le
 * alcanza (`venta_que_completa_un_voucher`). «Por más de lo que debe» deja de
 * frenar: ahora pide ese número.
 *
 * Todo lo que el formulario necesita saber para habilitar el botón, en un solo
 * sitio. La suma repartida tiene que dar EXACTO el comprobante: aceptar menos
 * deja una diferencia sin dueño (el banco movió $50 y el portal explicaría $45).
 * Un comprobante a nombre de otro, o sin beneficiario, va a aprobación solo.
 */
export function estadoDelCobro({ forma, montoDoc, reparto = {}, creditos = [], lectura = null, hayArchivo = false, motivo = '', deuda = null, otraVenta = '', repartir = false, cuentasLeidas = true, posLeidos = true }) {
    const pideAprobacion = forma === APROBACION;
    const conPapel = forma !== 'Efectivo' && !pideAprobacion;
    const sumaRepartida = Object.values(reparto).reduce((t, v) => t + (Number(v) || 0), 0);
    const totalPago = conPapel ? Number(montoDoc) : sumaRepartida;
    const excedeLaDeuda = lectura?.veredicto === 'MONTO_MAYOR_AL_SALDO'
        || (deuda != null && Number.isFinite(Number(deuda)) && totalPago > Number(deuda) + 0.004);
    const bloqueado = !!lectura && lectura.veredicto !== 'OK' && lectura.veredicto !== 'MONTO_MAYOR_AL_SALDO';
    const iraAprobacion = pideAprobacion || !!lectura?.nombreSinReconocer;
    /* Lo que sobra del papel sobre lo aplicado, cuando el papel pasa de la deuda. */
    const sobra = Number.isFinite(totalPago) ? Number((totalPago - sumaRepartida).toFixed(2)) : 0;
    const puedeOtraVenta = conPapel && excedeLaDeuda && sobra > 0.004;
    const numeroOtraVenta = puedeOtraVenta ? String(otraVenta ?? '').trim() : '';
    const parteOtraVenta = numeroOtraVenta ? sobra : 0;
    const cuadra = Number.isFinite(totalPago) && totalPago > 0
        && Math.abs(sumaRepartida + parteOtraVenta - totalPago) < 0.005;
    const seExcedeAlguno = creditos.some((h) => (Number(reparto[h.id]) || 0) > (Number(h.saldo) || 0) + 0.004);
    /* Un papel puede cubrir varias cuentas: sin haberlas leído todas, lo que
     * sobra parecería de otra venta. Y sin la lista, el pago con tarjeta
     * entraría sin decir en qué POS se cobró. */
    const sinLeer = (conPapel || repartir) && !cuentasLeidas ? 'cuentas'
        : forma === 'Tarjeta' && !posLeidos ? 'pos' : null;
    const listo = !sinLeer && !bloqueado && cuadra && !seExcedeAlguno
        && (!conPapel || (hayArchivo && !!lectura))
        && (!pideAprobacion || String(motivo).trim().length >= 5);
    // Con otra venta posible, lo que sobra lo explica su campo, no un «faltan».
    const descuadre = conPapel && totalPago > 0 && !cuadra && !puedeOtraVenta
        ? (sumaRepartida < totalPago
            ? { faltan: totalPago - sumaRepartida }
            : { sobran: sumaRepartida - totalPago })
        : null;
    /* `falta` (2026-11-14): el PRIMER motivo por el que no se puede cobrar, en
     * el orden del formulario, `{ texto, campo }` o null. `campo` es el
     * `data-campo`/`name` del diálogo del portal al que lleva el aviso del pie:
     * 'abono-comprobante' | 'abono-motivo' | 'abono-monto-doc' | `abona-<id>`.
     * Son las mismas condiciones que `listo` (un AND: el orden sólo elige el
     * texto), y debe valer `listo === !falta`. */
    const abona = (h) => (h ? `abona-${h.id}` : null);
    const excedido = creditos.find((h) => (Number(reparto[h.id]) || 0) > (Number(h.saldo) || 0) + 0.004);
    const falta = sinLeer ? { texto: AVISO_SIN_LEER[sinLeer], campo: null }
        : conPapel && !hayArchivo ? { texto: 'Sube el comprobante.', campo: 'abono-comprobante' }
        : conPapel && !lectura ? { texto: 'Falta que se lea el comprobante.', campo: 'abono-comprobante' }
        : bloqueado ? { texto: MOTIVO_DEL_FRENO[lectura.veredicto] || 'El comprobante no se pudo dar por bueno.', campo: 'abono-comprobante' }
        : pideAprobacion && String(motivo).trim().length < 5 ? { texto: 'Escribe el motivo.', campo: 'abono-motivo' }
        : !(Number.isFinite(totalPago) && totalPago > 0)
            ? (conPapel ? { texto: 'Escribe el monto del comprobante.', campo: 'abono-monto-doc' }
                : { texto: 'Escribe cuánto se le abona.', campo: abona(creditos[0]) })
        : excedido ? { texto: 'El abono pasa de lo que debe ese crédito.', campo: abona(excedido) }
        : puedeOtraVenta && !numeroOtraVenta
            ? { texto: `Sobran ${formatMoney(sobra)}. Elige la otra venta.`, campo: 'abono-otra-venta' }
        : !cuadra ? {
            texto: sumaRepartida < totalPago
                ? `Faltan ${formatMoney(totalPago - sumaRepartida)} por aplicar.`
                : `Sobran ${formatMoney(sumaRepartida - totalPago)} sobre el comprobante.`,
            campo: abona(creditos[0]),
        }
        : null;
    return { pideAprobacion, conPapel, sumaRepartida, totalPago, bloqueado, iraAprobacion, cuadra, seExcedeAlguno, listo, descuadre, falta, sinLeer, excedeLaDeuda, puedeOtraVenta, parteOtraVenta, numeroOtraVenta, sobra };
}

/** Lo que se le manda a la caja: crédito por crédito, sólo los que llevan algo. */
export function aplicacionesDelPago(creditos, reparto) {
    return creditos
        .filter((h) => Number(reparto[h.id]) > 0.004)
        .map((h) => ({ credito: h.credito, monto: Number(reparto[h.id]) }));
}
