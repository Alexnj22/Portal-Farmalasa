import { describe, it, expect } from 'vitest';
import { textoDelRenglon } from '@nucleo/utils/cargaDeCompra.js';

describe('textoDelRenglon', () => {
    it('corta el lote que llega con un \\r escrito (COFARSAL)', () => {
        expect(textoDelRenglon('PIERSAN|BETA-2-PAN AMP. N/D\\rLote: 05628 Cant.: 70. Fecha Exp.: 01/05/2031'))
            .toBe('PIERSAN · BETA-2-PAN AMP. N/D');
    });
    it('corta en un salto real y en «lote:» sin salto', () => {
        expect(textoDelRenglon('ACETAMINOFEN 500MG\r\nLOTE: X1')).toBe('ACETAMINOFEN 500MG');
        expect(textoDelRenglon('IBUPROFENO 400  lote: 123')).toBe('IBUPROFENO 400');
    });
    it('deja igual lo que ya está limpio', () => {
        expect(textoDelRenglon('LORATADINA 10MG X 10')).toBe('LORATADINA 10MG X 10');
        expect(textoDelRenglon(null)).toBe('');
    });
});
