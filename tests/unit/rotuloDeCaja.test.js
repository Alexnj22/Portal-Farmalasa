import { describe, expect, it } from 'vitest';
import { rotuloDeCaja } from '@nucleo/utils/bolsasTexto';

describe('rotuloDeCaja', () => {
    it('antepone «Caja de» sólo si el nombre no dice ya «caja»', () => {
        expect(rotuloDeCaja('Caja 2')).toBe('Caja 2');
        expect(rotuloDeCaja('MI CAJA')).toMatch(/^mi caja$/i);
        expect(rotuloDeCaja('ANA LOPEZ')).toMatch(/^Caja de ana lopez$/i);
    });
    it('sin nombre no dice nada', () => {
        for (const v of [null, undefined, '', '  ']) expect(rotuloDeCaja(v)).toBe('');
    });
});
