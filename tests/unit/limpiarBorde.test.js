import { describe, it, expect } from 'vitest';
import { limpiarBorde } from '@nucleo/utils/limpiarBorde';

// Lienzo de w×h transparente; `pinta(x, y, [r,g,b,a])`.
function lienzo(w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    const pinta = (x, y, c) => data.set(c, (y * w + x) * 4);
    const alfa = (x, y) => data[(y * w + x) * 4 + 3];
    return { img: { data, width: w, height: h }, pinta, alfa };
}

describe('limpiarBorde', () => {
    it('pela el halo blanco y deja el producto con color', () => {
        const { img, pinta, alfa } = lienzo(9, 9);
        // producto verde 3×3 en el centro, rodeado de un anillo blanco de 1 px
        for (let y = 2; y <= 6; y++) for (let x = 2; x <= 6; x++) pinta(x, y, [250, 250, 250, 255]);
        for (let y = 3; y <= 5; y++) for (let x = 3; x <= 5; x++) pinta(x, y, [20, 120, 60, 255]);
        const n = limpiarBorde(img);
        expect(n).toBe(16);
        expect(alfa(2, 2)).toBe(0);
        expect(alfa(4, 4)).toBe(255);
        expect(alfa(3, 3)).toBe(255);
    });

    it('un empaque blanco pierde a lo sumo tantas capas como pasadas', () => {
        const { img, pinta, alfa } = lienzo(12, 12);
        for (let y = 1; y <= 10; y++) for (let x = 1; x <= 10; x++) pinta(x, y, [255, 255, 255, 255]);
        limpiarBorde(img, { pasadas: 2 });
        expect(alfa(1, 1)).toBe(0);
        expect(alfa(2, 5)).toBe(0);
        expect(alfa(3, 5)).toBe(255);
    });

    it('quita lo semitransparente del borde aunque tenga color', () => {
        const { img, pinta, alfa } = lienzo(5, 5);
        pinta(2, 2, [200, 30, 30, 60]);
        limpiarBorde(img, { pasadas: 1 });
        expect(alfa(2, 2)).toBe(0);
    });
});

describe('medirHalo', () => {
    // Un cuadrado de 14×14 de `relleno` con un filo de 1 px de `filo`, en un lienzo de 20×20.
    const figura = (relleno, filo) => {
        const f = lienzo(20, 20);
        for (let y = 3; y <= 16; y++) for (let x = 3; x <= 16; x++) {
            f.pinta(x, y, x === 3 || x === 16 || y === 3 || y === 16 ? filo : relleno);
        }
        return f.img;
    };
    it('sin transparencia vale 1', async () => {
        const { medirHalo } = await import('@nucleo/utils/limpiarBorde');
        const lleno = lienzo(6, 6); for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) lleno.pinta(x, y, [255, 255, 255, 255]);
        expect(medirHalo(lleno.img)).toBe(1);
    });
    it('filo blanco alrededor de algo con color: halo; caja blanca: no', async () => {
        const { medirHalo } = await import('@nucleo/utils/limpiarBorde');
        expect(medirHalo(figura([20, 120, 60, 255], [250, 250, 250, 255]))).toBeGreaterThan(0.9);
        expect(medirHalo(figura([245, 245, 245, 255], [250, 250, 250, 255]))).toBe(0);
        expect(medirHalo(figura([20, 120, 60, 255], [20, 120, 60, 255]))).toBe(0);
    });
});
