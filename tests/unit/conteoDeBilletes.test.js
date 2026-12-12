import { describe, it, expect } from 'vitest';
import {
    conBorrar, conDigito, conMas, DENOMINACIONES, elegir, estaSumando, hayConteo, subtotalDe, totalDeBilletes, valorDe,
} from '@nucleo/utils/conteoDeBilletes';

const escribir = (e, texto) => [...texto].reduce((x, t) => (t === '+' ? conMas(x) : t === '<' ? conBorrar(x) : conDigito(x, t)), e);

describe('conteoDeBilletes', () => {
    it('suma billetes y monedas sin arrastrar decimales', () => {
        expect(totalDeBilletes({ m10: 3 })).toBe(0.3);
        expect(totalDeBilletes({ b100: 2, b50: 1, b20: 12, b10: 7, b5: 9, b1: 14, m100: 3, m25: 5, m10: 3, m5: 1, m1: 4 })).toBe(623.64);
        expect(totalDeBilletes(undefined)).toBe(0);
    });
    it('el subtotal es el de su denominación, y cada clave es única', () => {
        expect(subtotalDe({ b20: 12 }, DENOMINACIONES.find((d) => d.clave === 'b20'))).toBe(240);
        expect(new Set(DENOMINACIONES.map((d) => d.clave)).size).toBe(11);
    });
    it('en cero no hay conteo', () => {
        expect(hayConteo({ b20: 0 })).toBe(false);
        expect(hayConteo({ m1: 1 })).toBe(true);
    });
    it('contó 20 de $20 y aparecen 2 más: 22, no 202', () => {
        const primera = escribir(elegir({}, 'b20'), '20');
        expect(valorDe(primera)).toBe(20);
        const vuelta = elegir({ b20: 20 }, 'b20');
        expect(estaSumando(vuelta)).toBe(true);
        expect(valorDe(vuelta)).toBe(20);
        expect(valorDe(escribir(vuelta, '2'))).toBe(22);
    });
    it('el «+» suma sin cambiar de billete, las veces que haga falta', () => {
        expect(valorDe(escribir(elegir({}, 'b5'), '20+2+15'))).toBe(37);
        expect(valorDe(escribir(elegir({}, 'b5'), '+++7'))).toBe(7);
    });
    it('borrar: primero lo sumado, después el «+», después corrige lo que había', () => {
        const e = escribir(elegir({ b20: 20 }, 'b20'), '12');
        expect(valorDe(conBorrar(e))).toBe(21);
        expect(valorDe(escribir(e, '<<'))).toBe(20);
        const sinMas = escribir(e, '<<<');
        expect([valorDe(sinMas), estaSumando(sinMas)]).toEqual([20, false]);
        expect(valorDe(escribir(e, '<<<<'))).toBe(2);
        expect(valorDe(escribir(e, '<<<<<<<<'))).toBe(0);
    });
    it('no pasa de 9,999 ni guarda ceros a la izquierda', () => {
        expect(valorDe(escribir(elegir({ b1: 9990 }, 'b1'), '10'))).toBe(9991);
        expect(escribir(elegir({}, 'b1'), '007').digitos).toBe('7');
    });
});
