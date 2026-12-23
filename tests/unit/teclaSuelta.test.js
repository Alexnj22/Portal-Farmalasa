import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teclaSuelta } from '@nucleo/utils/teclaSuelta.js';

describe('una letra sola contesta, un lector no', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const escribir = (texto, cada) => {
        const alElegir = vi.fn(), tecla = teclaSuelta(['s', 'n'], alElegir);
        for (const c of texto) { tecla(c); vi.advanceTimersByTime(cada); }
        vi.advanceTimersByTime(1000);
        return alElegir.mock.calls.map(x => x[0]);
    };
    it('S y N sueltas contestan', () => {
        expect(escribir('s', 0)).toEqual(['s']);
        expect(escribir('N', 0)).toEqual(['n']);
    });
    it('un código leído no contesta, empiece, siga o termine con esas letras', () => {
        for (const c of ['SN1234', '12S', 'N12S', 'SS', 'AN']) expect(escribir(c, 15)).toEqual([]);
        expect(escribir(['S', 'Enter'], 15)).toEqual([]);
    });
});
