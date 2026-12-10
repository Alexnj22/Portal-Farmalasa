import { describe, expect, it, vi } from 'vitest';

vi.mock('@nucleo/supabaseClient', () => ({ supabase: {} }));

import { enPresentaciones, salasParaOtroConteo } from '@nucleo/data/consultasExistencia';

describe('pedir otro conteo', () => {
    it('sólo a las sucursales que ya contaron, cuadren o no', () => {
        const salas = ['PENDIENTE', 'RECONTAR', 'CUADRA', 'DESCUADRE', 'AJUSTADA', 'SIN_AJUSTE'].map((estado, i) => ({ id: i, estado }));
        expect(salasParaOtroConteo(salas).map(s => s.estado)).toEqual(['CUADRA', 'DESCUADRE', 'AJUSTADA', 'SIN_AJUSTE']);
        expect(salasParaOtroConteo(null)).toEqual([]);
    });
});


describe('enPresentaciones', () => {
    it('el texto de la base manda (ya trae su plural)', () => {
        expect(enPresentaciones('15 unidades', 15)).toBe('15 unidades');
        expect(enPresentaciones('2 cajas x 30', 60)).toBe('2 cajas x 30');
    });
    it('sin texto: 1 unidad, varias unidades, y nada con 0', () => {
        expect(enPresentaciones(null, 1)).toBe('1 unidad');
        expect(enPresentaciones(null, 15)).toBe('15 unidades');
        expect(enPresentaciones('0', 0)).toBe('nada');
        expect(enPresentaciones(null, null)).toBe('nada');
    });
});
