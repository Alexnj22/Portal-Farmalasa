// Contar efectivo por denominación: cuántos de 20, de 10, de 5… y el total.
// Lo usa la calculadora flotante del conteo de bolsas de la app
// (`componentes/caja/CalculadoraDeBilletes`). La cuenta va en CENTAVOS: con
// decimales, tres monedas de $0.10 dan 0.30000000000000004 y la bolsa «no cuadra».

/** @type {{ clave: string, centavos: number, rotulo: string, nombre: string }[]} */
export const DENOMINACIONES = [
    { clave: 'b100', centavos: 10000, rotulo: '$100', nombre: 'Billetes de $100' },
    { clave: 'b50', centavos: 5000, rotulo: '$50', nombre: 'Billetes de $50' },
    { clave: 'b20', centavos: 2000, rotulo: '$20', nombre: 'Billetes de $20' },
    { clave: 'b10', centavos: 1000, rotulo: '$10', nombre: 'Billetes de $10' },
    { clave: 'b5', centavos: 500, rotulo: '$5', nombre: 'Billetes de $5' },
    { clave: 'b1', centavos: 100, rotulo: '$1', nombre: 'Billetes de $1' },
    { clave: 'm100', centavos: 100, rotulo: '$1 moneda', nombre: 'Monedas de $1' },
    { clave: 'm25', centavos: 25, rotulo: '25¢', nombre: 'Monedas de 25 centavos' },
    { clave: 'm10', centavos: 10, rotulo: '10¢', nombre: 'Monedas de 10 centavos' },
    { clave: 'm5', centavos: 5, rotulo: '5¢', nombre: 'Monedas de 5 centavos' },
    { clave: 'm1', centavos: 1, rotulo: '1¢', nombre: 'Monedas de 1 centavo' },
];

const TOPE = 9999;

/** Cuántos hay de una denominación. @param {Record<string, number>} cuenta @param {string} clave */
export const cuantosDe = (cuenta, clave) => Number(cuenta?.[clave]) || 0;

/** Lo que suma una denominación, en dólares. */
export const subtotalDe = (cuenta, d) => (cuantosDe(cuenta, d.clave) * d.centavos) / 100;

/** El total contado, en dólares. @param {Record<string, number>} cuenta */
export const totalDeBilletes = (cuenta) => DENOMINACIONES.reduce((t, d) => t + cuantosDe(cuenta, d.clave) * d.centavos, 0) / 100;

/** ¿Se anotó algo? @param {Record<string, number>} cuenta */
export const hayConteo = (cuenta) => DENOMINACIONES.some((d) => cuantosDe(cuenta, d.clave) > 0);

/** Escribir un dígito detrás de lo que ya hay. Pasado el tope no cambia. */
export function conDigito(cuenta, clave, digito) {
    const n = cuantosDe(cuenta, clave) * 10 + Number(digito);
    return n > TOPE ? cuenta : { ...cuenta, [clave]: n };
}

/** Borrar el último dígito. */
export const sinDigito = (cuenta, clave) => ({ ...cuenta, [clave]: Math.floor(cuantosDe(cuenta, clave) / 10) });

/** La denominación que sigue; después de la última vuelve a la primera. */
export function siguienteDenominacion(clave) {
    const i = DENOMINACIONES.findIndex((d) => d.clave === clave);
    return DENOMINACIONES[(i + 1) % DENOMINACIONES.length].clave;
}
