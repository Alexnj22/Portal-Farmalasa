// ── Un movimiento de caja sin comprobante (2026-12-05) ──────────────────────
//
// Pedido del usuario al ver una salida avisada como «Ingreso sin comprobante»:
// «mejoremos el proceso: cuando son sin comprobante, ¿por qué? También validar
// que no se haga salida en vez de entrada o al revés».
//
// Dos cosas, con las mismas reglas en el portal y la app:
//   1. El porqué se ELIGE de una lista corta (y se completa sólo si hace
//      falta). Escrito a mano salían «NO HAY» o «Se le entregó a Francisco»,
//      que no dicen por qué no hay papel.
//   2. Si lo escrito suena al otro sentido —«pago de gasolina» anotado como
//      ingreso—, se pregunta antes de anotar. No frena: confirma.

/** Los porqués de cada sentido. `detalle`: pide escribir algo más. */
export const MOTIVOS_SIN_COMPROBANTE = {
    SALIDA: [
        { codigo: 'NO_DIERON', texto: 'No dieron factura ni recibo' },
        { codigo: 'LLEGA_DESPUES', texto: 'La factura llega después' },
        { codigo: 'ANTICIPO', texto: 'Es un anticipo: aún no se compra' },
        { codigo: 'SE_PERDIO', texto: 'Se perdió el comprobante' },
        { codigo: 'OTRO', texto: 'Otro motivo', detalle: true },
    ],
    ENTRADA: [
        { codigo: 'NO_DIERON', texto: 'No hay boleta ni recibo' },
        { codigo: 'LLEGA_DESPUES', texto: 'El comprobante llega después' },
        { codigo: 'SE_PERDIO', texto: 'Se perdió el comprobante' },
        { codigo: 'OTRO', texto: 'Otro motivo', detalle: true },
    ],
};

export const motivosDe = (sentido) => MOTIVOS_SIN_COMPROBANTE[sentido === 'SALIDA' ? 'SALIDA' : 'ENTRADA'];

/**
 * Qué falta del porqué, o null si está completo. Con «Otro motivo» hay que
 * escribirlo; con los demás, el detalle es opcional.
 */
export function faltaEnMotivo(sentido, codigo, detalle = '') {
    const m = motivosDe(sentido).find((x) => x.codigo === codigo);
    if (!m) return 'Elige por qué no hay comprobante.';
    if (m.detalle && String(detalle).trim().length < 5) return 'Escribe por qué no hay comprobante.';
    return null;
}

/** La nota que viaja con la solicitud: el porqué y, si lo hay, el detalle. */
export function notaSinComprobante(sentido, codigo, detalle = '') {
    const m = motivosDe(sentido).find((x) => x.codigo === codigo);
    const d = String(detalle ?? '').trim();
    if (!m) return d;
    if (m.detalle) return d;
    return d ? `${m.texto}: ${d}` : m.texto;
}

/* Palabras que delatan el sentido. Se mira lo que se escribió (tipo + detalle
 * + quién), en minúsculas y sin tildes. Una palabra de los dos lados no decide. */
const SUENA_A = {
    SALIDA: /\b(pago|pague|pagamos|pagar|compra|compre|compramos|gasto|gaste|gasolina|combustible|entrego|entregue|entregamos|retira|retiro|prestamo|adelanto|viatico|flete|taxi|mandado)\b/,
    // «Devolución» no: se devuelve a un cliente (sale) y un cliente devuelve (entra).
    ENTRADA: /\b(abono|abona|reintegro|reintegra|recibi|recibimos|cobro|cobramos|sobrante)\b/,
};
const plano = (t) => String(t ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** 'SALIDA' | 'ENTRADA' si el texto suena claramente a uno; null si no se sabe. */
export function sentidoQueSuena(texto) {
    const t = plano(texto);
    if (!t.trim()) return null;
    const sale = SUENA_A.SALIDA.test(t);
    const entra = SUENA_A.ENTRADA.test(t);
    if (sale === entra) return null;
    return sale ? 'SALIDA' : 'ENTRADA';
}

/**
 * El aviso cuando lo escrito suena al otro sentido, o null. `sentido` es el
 * que se está anotando.
 */
export function avisoDeSentido(sentido, texto) {
    const suena = sentidoQueSuena(texto);
    if (!suena || suena === sentido) return null;
    return suena === 'SALIDA'
        ? 'Esto parece una salida: dinero que sale de la caja. Revisa que sea un ingreso.'
        : 'Esto parece un ingreso: dinero que entra a la caja. Revisa que sea una salida.';
}
