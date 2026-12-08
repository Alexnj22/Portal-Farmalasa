import { describe, it, expect } from 'vitest';
import { esFondoBlanco, mascaraSinBlancoDelBorde, combinarConFondoBlanco } from '@nucleo/utils/fondoBlanco';

function lienzo(w, h, color = [255, 255, 255, 255]) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) data.set(color, p * 4);
    return { data, width: w, height: h };
}
const pinta = (img, x, y, c) => img.data.set(c, (y * img.width + x) * 4);
const alfa = (img, x, y) => img.data[(y * img.width + x) * 4 + 3];

describe('fondoBlanco', () => {
    it('reconoce un contorno blanco y uno que no', () => {
        expect(esFondoBlanco(lienzo(10, 10))).toBe(true);
        expect(esFondoBlanco(lienzo(10, 10, [90, 90, 90, 255]))).toBe(false);
    });

    it('el blanco encerrado por el producto se queda', () => {
        const img = lienzo(7, 7);
        for (let y = 1; y <= 5; y++) for (let x = 1; x <= 5; x++) if (x === 1 || x === 5 || y === 1 || y === 5) pinta(img, x, y, [0, 80, 0, 255]);
        const q = mascaraSinBlancoDelBorde(img);
        expect(q[0]).toBe(0);              // esquina: fondo
        expect(q[3 * 7 + 3]).toBe(1);      // centro blanco encerrado: caja
    });

    it('recupera la caja blanca que el modelo dejó transparente', () => {
        const original = lienzo(7, 7);
        for (let y = 1; y <= 5; y++) for (let x = 1; x <= 5; x++) if (x === 1 || x === 5 || y === 1 || y === 5) pinta(original, x, y, [0, 80, 0, 255]);
        const recorte = lienzo(7, 7, [0, 0, 0, 0]);
        pinta(recorte, 1, 1, [0, 80, 0, 255]);
        pinta(recorte, 0, 0, [255, 255, 255, 200]);   // halo que el modelo dejó en el fondo
        const n = combinarConFondoBlanco(recorte, original);
        expect(n).toBeGreaterThan(0);
        expect(alfa(recorte, 3, 3)).toBe(255);
        expect(alfa(recorte, 0, 0)).toBe(200);        // lo del fondo queda como dijo el modelo
    });
});
