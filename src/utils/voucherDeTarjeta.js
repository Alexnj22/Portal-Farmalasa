// La foto del voucher al cobrar con tarjeta (2026-12-23): lo que dice el papel
// llena el POS, la boleta, los últimos 4 y la autorización. Quien cobra revisa.
// Lo usan la pantalla y las funciones `leer-pago-de-credito` y `preventa-caja`.
import { formatMoney } from './formatNumber.js';

/* El número entero de una tarjeta tiene de 13 a 19 dígitos, a veces en grupos.
 * Se corta TODO lo que tenga ese largo, sea o no de una tarjeta: el POS, la
 * boleta y la autorización son más cortos y no se pierde nada. */
const LARGO_DE_TARJETA = /\d(?:[ .-]{0,2}\d){12,}/g;

/** Lo leído, sin ningún número con largo de tarjeta: quedan sus últimos 4. */
export function sinNumeroDeTarjeta(v) {
    if (typeof v === 'number') return Math.abs(v) >= 1e12 ? sinNumeroDeTarjeta(String(v)) : v;
    if (typeof v === 'string') return v.replace(LARGO_DE_TARJETA, (n) => `****${n.replace(/\D/g, '').slice(-4)}`);
    if (Array.isArray(v)) return v.map(sinNumeroDeTarjeta);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sinNumeroDeTarjeta(x)]));
    return v;
}

const digitos = (v) => String(v ?? '').replace(/\D/g, '');

/** Los datos del cobro que trae el papel; lo que no tiene su forma queda vacío y se escribe a mano. */
export function datosDelVoucher(leido) {
    const boleta = digitos(leido?.numero_boleta);
    const ultimos4 = digitos(leido?.ultimos4).slice(-4); // «421338******0887» también sirve
    const autorizacion = String(leido?.autorizacion ?? leido?.referencia ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const monto = Number(leido?.monto);
    return {
        boleta: boleta && boleta.length <= 12 ? boleta : '',
        ultimos4: ultimos4.length === 4 ? ultimos4 : '',
        autorizacion: /^[A-Z0-9]{4,8}$/.test(autorizacion) ? autorizacion : '',
        monto: Number.isFinite(monto) && monto > 0 ? Math.round(monto * 100) / 100 : null,
    };
}

const centavos = (v) => Math.round((Number(v) || 0) * 100);

/** ¿La foto sirve para llenar los datos? */
export const voucherLegible = (l) => Boolean(l && !['NO_ES_COMPROBANTE', 'ILEGIBLE'].includes(l.veredicto));

/** Con tarjeta, lo primero es la foto: mientras no haya ni foto ni datos a mano. */
export const faltaElVoucher = (d) => !d?.foto && !d?.manual && !d?.boleta;

/** Lo que hay que mirar antes de cobrar. Avisa; no detiene la venta. */
export function avisosDelVoucher({ lectura, total, branchId }) {
    if (!lectura) return [];
    if (lectura.veredicto === 'NO_ES_COMPROBANTE') return ['Esa foto no es un voucher. Toma otra o escribe los datos.'];
    if (lectura.veredicto === 'ILEGIBLE') return ['El voucher no se lee. Toma otra foto o escribe los datos.'];
    const avisos = [];
    const { monto } = datosDelVoucher(lectura.leido);
    if (lectura.leido?.aprobado === false) avisos.push('El voucher dice que el pago no pasó. Revísalo.');
    if (monto != null && Number(total) > 0 && centavos(monto) !== centavos(total)) {
        avisos.push(`El voucher es de ${formatMoney(monto)} y aquí se cobran ${formatMoney(Number(total))}.`);
    }
    if (lectura.pos?.branch_id != null && Number(lectura.pos.branch_id) !== Number(branchId)) {
        avisos.push(`Ese POS es de ${lectura.pos.sucursal ?? 'otra sucursal'}.`);
    }
    if (!lectura.pos) avisos.push('No se reconoció el POS del voucher. Revísalo.');
    return avisos;
}

/** Lo que se le firma a una lectura: el POS, si el papel lo confirma y en qué sucursal se cobra. */
export const veredictoDelPos = (pos, branchId) => `POS ${pos?.terminal ?? '-'} ${pos?.confirmado ? 'confirmado' : 'leido'} ${Number(branchId)}`;

/** Lo que se manda al cobrar: los datos escritos, la dirección de la foto y lo leído. Nunca el archivo. */
export function detalleParaCobrar(detalle = {}, foto = null) {
    const { foto: _archivo, lectura, manual: _manual, ...datos } = detalle;
    if (!foto && !lectura) return datos;
    return { ...datos, voucher: { ...(foto ? { foto } : {}), ...(lectura ? { lectura } : {}) } };
}
