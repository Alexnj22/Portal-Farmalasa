import { describe, it, expect } from 'vitest';
import { varita } from '@nucleo/utils/varita';

function lienzo(w, h, color) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) data.set(color, p * 4);
    return { data, width: w, height: h };
}
const pinta = (img, x, y, c) => img.data.set(c, (y * img.width + x) * 4);
const alfa = (img, x, y) => img.data[(y * img.width + x) * 4 + 3];

describe('varita', () => {
    it('borra lo conectado y parecido, no lo separado por otro color', () => {
        const img = lienzo(6, 3, [250, 250, 250, 255]);
        for (let y = 0; y < 3; y++) pinta(img, 3, y, [20, 90, 40, 255]);   // columna verde
        const n = varita(img, 0, 0, { tolerancia: 20 });
        expect(n).toBe(9);
        expect(alfa(img, 2, 1)).toBe(0);
        expect(alfa(img, 3, 1)).toBe(255);
        expect(alfa(img, 5, 1)).toBe(255);   // blanco del otro lado: no conectado
    });

    it('compara contra el color tocado, no camina por un degradado', () => {
        const img = lienzo(10, 1, [0, 0, 0, 255]);
        for (let x = 0; x < 10; x++) pinta(img, x, 0, [255 - x * 15, 255 - x * 15, 255 - x * 15, 255]);
        varita(img, 0, 0, { tolerancia: 30 });
        expect(alfa(img, 2, 0)).toBe(0);
        expect(alfa(img, 3, 0)).toBe(255);
    });

    it('sobre algo ya transparente no hace nada', () => {
        const img = lienzo(3, 3, [0, 0, 0, 0]);
        expect(varita(img, 1, 1)).toBe(0);
    });
});
