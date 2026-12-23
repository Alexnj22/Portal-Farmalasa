import { describe, expect, it } from 'vitest';
import { lineaDeFeriado } from '../../supabase/functions/auto-copy-weekly-roster/lineaDeFeriado.ts';

const salas = new Map([[4, 'Salud 1'], [25, 'Salud 2'], [28, 'Salud 4']]);
const patronal = { cae: '2026-12-30', name: 'Fiestas Patronales', type: 'LOCAL', municipality: 'El Paraíso' };

describe('el asueto en el aviso de la copia de horarios', () => {
    it('uno nacional sale sin sucursal', () => {
        expect(lineaDeFeriado({ cae: '2027-01-01', name: 'Año Nuevo', type: 'NATIONAL' }, salas))
            .toBe('• 2027-01-01: Año Nuevo');
    });
    it('una fiesta patronal nombra sus sucursales', () => {
        expect(lineaDeFeriado({ ...patronal, branch_ids: [28] }, salas)).toBe('• 2026-12-30: Fiestas Patronales, sólo en Salud 4');
        expect(lineaDeFeriado({ ...patronal, branch_ids: [4, '25'] }, salas)).toContain('sólo en Salud 1, Salud 2');
    });
    it('sin sucursales o sin sus nombres, nunca parece de todas', () => {
        expect(lineaDeFeriado(patronal, salas)).toContain('sólo en El Paraíso');
        expect(lineaDeFeriado({ ...patronal, branch_ids: [28] }, new Map())).toContain('sólo en El Paraíso');
        expect(lineaDeFeriado({ ...patronal, municipality: null }, salas)).toContain('sólo en algunas sucursales');
    });
});
