import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { COLORES_DE_META, COLORES_DE_REPARTO, SIN_COLOR_PROPIO, colorDeReparto } from '@nucleo/utils/coloresDeReparto';

describe('colores de reparto por sucursal', () => {
    it.each([['reparto', COLORES_DE_REPARTO], ['meta', COLORES_DE_META]])('%s: ocho y ninguno repetido', (_, lista) => {
        expect(lista).toHaveLength(8);
        expect(new Set(lista).size).toBe(8);
    });

    it('pasada la lista no vuelve al primer color', () => {
        expect(colorDeReparto(8)).toBe(SIN_COLOR_PROPIO);
        expect(colorDeReparto(8, COLORES_DE_META)).toBe(SIN_COLOR_PROPIO);
        expect([...COLORES_DE_REPARTO, ...COLORES_DE_META]).not.toContain(SIN_COLOR_PROPIO);
    });

    it('los dos colores del reparto existen en claro y en los dos oscuros', () => {
        const css = fs.readFileSync('src/index.css', 'utf8');
        for (const n of [7, 8]) {
            expect(css.match(new RegExp(`--reparto-${n}: #`, 'g'))).toHaveLength(3);
            expect(css).toContain(`--color-reparto-${n}: var(--reparto-${n});`);
        }
    });
});
