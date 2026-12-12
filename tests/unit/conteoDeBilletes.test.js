import { describe, it, expect } from 'vitest';
import { conDigito, hayConteo, siguienteDenominacion, sinDigito, subtotalDe, totalDeBilletes, DENOMINACIONES } from '@nucleo/utils/conteoDeBilletes';

describe('conteoDeBilletes', () => {
    it('suma billetes y monedas sin arrastrar decimales', () => {
        expect(totalDeBilletes({ m10: 3 })).toBe(0.3);
        expect(totalDeBilletes({ b100: 2, b50: 1, b20: 12, b10: 7, b5: 9, b1: 14, m100: 3, m25: 5, m10: 3, m5: 1, m1: 4 })).toBe(623.64);
        expect(totalDeBilletes({})).toBe(0);
        expect(totalDeBilletes(undefined)).toBe(0);
    });
    it('el subtotal es el de su denominación', () => {
        const de20 = DENOMINACIONES.find((d) => d.clave === 'b20');
        expect(subtotalDe({ b20: 12 }, de20)).toBe(240);
    });
    it('escribe y borra dígito por dígito, sin pasar de 9,999', () => {
        let c = conDigito({}, 'b20', 1);
        c = conDigito(c, 'b20', 2);
        expect(c.b20).toBe(12);
        expect(sinDigito(c, 'b20').b20).toBe(1);
        expect(sinDigito({}, 'b20').b20).toBe(0);
        expect(conDigito({ b1: 9999 }, 'b1', 5).b1).toBe(9999);
    });
    it('en cero no hay conteo: no se pasa un $0.00 a la bolsa por accidente', () => {
        expect(hayConteo({ b20: 0 })).toBe(false);
        expect(hayConteo({ m1: 1 })).toBe(true);
    });
    it('siguiente recorre todas y vuelve a la primera', () => {
        expect(siguienteDenominacion('b100')).toBe('b50');
        expect(siguienteDenominacion('m1')).toBe('b100');
    });
});
