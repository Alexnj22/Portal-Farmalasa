// Contar efectivo por denominación: cuántos de 20, de 10, de 5… y el total.
// Lo usa la calculadora flotante del conteo de bolsas de la app
// (`componentes/caja/CalculadoraDeBilletes`). La cuenta va en CENTAVOS: con
// decimales, tres monedas de $0.10 dan 0.30000000000000004 y la bolsa «no cuadra».

/** @typedef {{ clave: string, centavos: number, rotulo: string, nombre: string }} Denominacion */

export const BILLETES = [
    { clave: 'b100', centavos: 10000, rotulo: '$100', nombre: 'Billetes de $100' },
    { clave: 'b50', centavos: 5000, rotulo: '$50', nombre: 'Billetes de $50' },
    { clave: 'b20', centavos: 2000, rotulo: '$20', nombre: 'Billetes de $20' },
    { clave: 'b10', centavos: 1000, rotulo: '$10', nombre: 'Billetes de $10' },
    { clave: 'b5', centavos: 500, rotulo: '$5', nombre: 'Billetes de $5' },
    { clave: 'b1', centavos: 100, rotulo: '$1', nombre: 'Billetes de $1' },
];

export const MONEDAS = [
    { clave: 'm100', centavos: 100, rotulo: '$1', nombre: 'Monedas de $1' },
    { clave: 'm25', centavos: 25, rotulo: '25¢', nombre: 'Monedas de 25 centavos' },
    { clave: 'm10', centavos: 10, rotulo: '10¢', nombre: 'Monedas de 10 centavos' },
    { clave: 'm5', centavos: 5, rotulo: '5¢', nombre: 'Monedas de 5 centavos' },
    { clave: 'm1', centavos: 1, rotulo: '1¢', nombre: 'Monedas de 1 centavo' },
];

export const DENOMINACIONES = [...BILLETES, ...MONEDAS];

const TOPE = 9999;

/** Cuántos hay de una denominación. @param {Record<string, number>} cuenta @param {string} clave */
export const cuantosDe = (cuenta, clave) => Number(cuenta?.[clave]) || 0;

/** Lo que suma una denominación, en dólares. */
export const subtotalDe = (cuenta, d) => (cuantosDe(cuenta, d.clave) * d.centavos) / 100;

/** El total contado, en dólares. @param {Record<string, number>} cuenta */
export const totalDeBilletes = (cuenta) => DENOMINACIONES.reduce((t, d) => t + cuantosDe(cuenta, d.clave) * d.centavos, 0) / 100;

/** ¿Se anotó algo? @param {Record<string, number>} cuenta */
export const hayConteo = (cuenta) => DENOMINACIONES.some((d) => cuantosDe(cuenta, d.clave) > 0);

// ── Lo que se está escribiendo ──────────────────────────────────────────────
// Como una calculadora: `base` es lo que ya había y `digitos` lo que se suma.
// Volver a una denominación que ya tiene cantidad empieza SUMANDO: contaron 20
// de $20, aparecen 2 más, se toca $20 y se escribe 2 → 22. Antes el 2 se pegaba
// detrás y quedaban 202.

/** @typedef {{ clave: string, base: number, digitos: string }} Edicion */

/** Elegir una denominación. @returns {Edicion} */
export const elegir = (cuenta, clave) => ({ clave, base: cuantosDe(cuenta, clave), digitos: '' });

/** Cuántos van con lo escrito. @param {Edicion} e */
export const valorDe = (e) => e.base + (Number(e.digitos) || 0);

/** ¿Se está sumando sobre algo que ya había? @param {Edicion} e */
export const estaSumando = (e) => e.base > 0;

/** Un dígito. Pasado el tope no cambia. @param {Edicion} e @returns {Edicion} */
export function conDigito(e, digito) {
    const nueva = { ...e, digitos: String(Number(`${e.digitos}${digito}`)) };
    return valorDe(nueva) > TOPE ? e : nueva;
}

/** La tecla «+»: lo que va se junta y se empieza a sumar. @param {Edicion} e @returns {Edicion} */
export const conMas = (e) => ({ ...e, base: valorDe(e), digitos: '' });

/**
 * Borrar, de atrás para adelante: el último dígito; sin dígitos, el «+», y ahí
 * lo que había se puede corregir. @param {Edicion} e @returns {Edicion}
 */
export function conBorrar(e) {
    if (e.digitos) return { ...e, digitos: e.digitos.slice(0, -1) };
    return e.base > 0 ? { ...e, base: 0, digitos: String(e.base) } : e;
}
