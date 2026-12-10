import { describe, expect, it, vi } from 'vitest';

vi.mock('@nucleo/supabaseClient', () => ({ supabase: {} }));

import { salasParaOtroConteo } from '@nucleo/data/consultasExistencia';

describe('pedir otro conteo', () => {
    it('sólo a las sucursales que ya contaron, cuadren o no', () => {
        const salas = ['PENDIENTE', 'RECONTAR', 'CUADRA', 'DESCUADRE', 'AJUSTADA', 'SIN_AJUSTE'].map((estado, i) => ({ id: i, estado }));
        expect(salasParaOtroConteo(salas).map(s => s.estado)).toEqual(['CUADRA', 'DESCUADRE', 'AJUSTADA', 'SIN_AJUSTE']);
        expect(salasParaOtroConteo(null)).toEqual([]);
    });
});
