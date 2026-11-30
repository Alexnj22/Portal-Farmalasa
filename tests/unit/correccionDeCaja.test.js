import { describe, it, expect } from 'vitest';
import { correccionDeCaja, motivoDeCorreccionEnTraslado } from '@nucleo/utils/loteDeEnvio';

const reg = { lote: 'BFD028', vence: '2029-04-01', sinAsignar: false };

describe('correccionDeCaja', () => {
    it('la caja trae otro lote: corrige del registrado al de la caja', () => {
        expect(correccionDeCaja(reg, { lote: ' bxx111 ', vence: '2028-06-01' }, 40)).toEqual({
            lote: 'BFD028', vence: '2029-04-01', unidades: 40, loteNuevo: 'BXX111', venceNuevo: '2028-06-01',
        });
    });
    it('mismo lote y misma fecha: nada que corregir', () => {
        expect(correccionDeCaja(reg, { lote: 'bfd028', vence: '2029-04-01' }, 40)).toBeNull();
    });
    it('mismo número con otra fecha: sí se corrige', () => {
        expect(correccionDeCaja(reg, { lote: 'BFD028', vence: '2029-05-01' }, 40)?.venceNuevo).toBe('2029-05-01');
    });
    it('sin caja escrita, sin elección o sin lote asignado: nada', () => {
        expect(correccionDeCaja(reg, null, 40)).toBeNull();
        expect(correccionDeCaja(reg, { lote: 'X', vence: '' }, 40)).toBeNull();
        expect(correccionDeCaja(null, { lote: 'X', vence: '2028-01-01' }, 40)).toBeNull();
        expect(correccionDeCaja({ lote: 'GENERICO', vence: '', sinAsignar: true }, { lote: 'X', vence: '2028-01-01' }, 40)).toBeNull();
    });
    it('el motivo nombra la sucursal y el lote', () => {
        expect(motivoDeCorreccionEnTraslado('Salud 3', 'BXX111')).toBe('Traslado a Salud 3: la caja trae el lote BXX111');
    });
});
