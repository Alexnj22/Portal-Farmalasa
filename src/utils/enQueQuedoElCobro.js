import { formatMoney } from './formatNumber.js';

/* En qué quedó un cobro del kiosco (2026-12-24).
 *
 * Sólo `NO_SE_COBRO` asegura que no se cobró. Un código que falta, uno nuevo o
 * un corte de red son «no se sabe»: decir «No se cobró» invita a pasar otra vez
 * la tarjeta. */

const POR_CODIGO = {
    NO_SE_COBRO: 'sin_cobro', EN_CURSO: 'en_curso', NO_SE_SABE: 'no_se_sabe', GUARDADA: 'guardada', GUARDADA_CON_OTRA_FORMA: 'guardada',
};
const ESTADOS = ['cobrada', 'sin_cobro', 'guardada', 'en_curso', 'no_se_sabe'];

/** Lo que contestó `cobrarPreventa`: `cobrada`, `sin_cobro`, `guardada`, `en_curso` o `no_se_sabe`. */
export function casoDelCobro(r) {
    if (r?.ok) return 'cobrada';
    if (r?.caja_distinta || r?.total_cambio) return 'sin_cobro';
    return Object.hasOwn(POR_CODIGO, r?.codigo ?? '') ? POR_CODIGO[r.codigo] : 'no_se_sabe';
}

/** Lo que contestó `estadoDelCobro`. `null` = no se pudo leer. */
export function casoDelEstado(r) {
    if (!r?.ok) return null;
    return ESTADOS.includes(r.estado) ? r.estado : 'no_se_sabe';
}

const FORMA = {
    contado: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', cheque: 'Cheque', credito: 'Crédito', bitcoin: 'Bitcoin', mixto: 'Mixto',
};
export const nombreDeForma = (pago) => FORMA[pago] ?? 'la forma guardada';

const datosDe = (x) => [
    x.terminal, x.boleta && `boleta ${x.boleta}`, x.banco, x.referencia && `referencia ${x.referencia}`, x.numero && `número ${x.numero}`,
].filter(Boolean);

/** Con qué quedó guardada, un renglón por forma: «Tarjeta · Promerica · boleta 001234». */
export function renglonesDeLoGuardado(g) {
    if (!g) return [];
    const partes = Array.isArray(g.mixto) ? g.mixto : [g];
    return partes.map((x) => [nombreDeForma(x.pago), Array.isArray(g.mixto) && Number(x.monto) > 0 ? formatMoney(Number(x.monto)) : null, ...datosDe(x)]
        .filter(Boolean).join(' · '));
}

const FORMA_DEL_COPAGO = { EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', TRANSFERENCIA: 'Transferencia' };

/** El copago de Mapfre y cómo se pagó: «$2.34 · Tarjeta · boleta 001234». `null` si no lleva. */
export function copagoEnTexto(c) {
    if (!(Number(c?.monto) > 0)) return null;
    return [formatMoney(Number(c.monto)), FORMA_DEL_COPAGO[c.forma_pago] ?? 'sin forma de pago', ...datosDe(c)].join(' · ');
}

/** ¿Ese pago lleva una tarjeta que ya se pudo pasar? */
export const llevaTarjeta = (pago, partes) => pago === 'tarjeta' || (pago === 'mixto' && (partes ?? []).some((x) => x.pago === 'tarjeta'));

/** ¿Ya hay voucher de una tarjeta de esta venta? Vale el del pago o el del copago, que guarda su número en `numero`. */
export function hayVoucher({ pago, detalle = null, partes = null, copago = null }) {
    const tarjetas = pago === 'tarjeta' ? [detalle] : pago === 'mixto' ? (partes ?? []).filter((x) => x.pago === 'tarjeta').map((x) => x.detalle) : [];
    return tarjetas.some((d) => Boolean(d?.foto || d?.boleta)) || (copago?.forma === 'TARJETA' && Boolean(copago.foto || copago.numero));
}

export const TITULO_DEL_CASO = {
    no_se_sabe: 'No se sabe si se cobró', en_curso: 'Se está cobrando', guardada: 'Falta terminar el cobro',
};

/** Qué hacer con la venta, en frases cortas. */
export function queHacer({ caso, tarjeta = false, otraForma = false, pago = null }) {
    const noRepitas = tarjeta ? 'No pases otra vez la tarjeta ni cobres esta venta de otra forma.' : 'No la cobres otra vez ni hagas otra venta igual.';
    if (caso === 'en_curso') return [noRepitas, 'Otro equipo o el toque anterior la está cobrando.'];
    if (caso === 'guardada') {
        return [
            otraForma ? `La venta ya estaba guardada con otros datos de pago.${pago ? ` No se cobró con ${nombreDeForma(pago)}.` : ''}` : 'La venta quedó guardada en la caja.',
            tarjeta ? 'No pases otra vez la tarjeta.' : null,
            'Si el cliente pagó de otra forma, avisa a Soporte antes de terminar.',
        ].filter(Boolean);
    }
    return [noRepitas, 'Se revisa sola con la caja. Puede tardar unos minutos.', 'Si sigue así después de media hora, la resuelve administración.'];
}
