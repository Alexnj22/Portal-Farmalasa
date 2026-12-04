import { describe, it, expect } from 'vitest';
import { filasDePack, preguntaDePack, unidadesPorCosto } from '@nucleo/utils/cargaDeCompra';

describe('preguntaDePack', () => {
    it('2PACK sin decidir: 3 × $8.60 separado son 6 a $4.30', () => {
        const r = { cantidad: 3, costo: 8.6, producto_id: 4621, producto: 'OFF CREMA', pack_nuevo: { unidades: 2 } };
        expect(preguntaDePack(r).texto).toContain('entran 6 a $4.30');
        expect(preguntaDePack(r).partes).toEqual([]);
        expect(filasDePack(r)).toEqual([{ producto: { id: 4621, nombre: 'OFF CREMA' }, unidades: '2', porcentaje: '100' }]);
    });
    it('cambió el precio: guarda lo que se propone', () => {
        const p = (unidades) => [{ product_id: 1, producto: 'A', unidades, porcentaje: 100 }];
        const q = preguntaDePack({ costo: 64.86, pack_por_confirmar: { partes: p(6), propuesta: p(9), cambios: ['precio'], precio_antes: 44.07 } });
        expect(q.titulo).toBe('¿Ahora trae 9 de A?');
        expect(q.partes).toEqual([{ product_id: 1, unidades: 9, porcentaje: 100 }]);
    });
    it('nada que preguntar', () => { expect(preguntaDePack({})).toBe(null); expect(filasDePack({})).toEqual([]); });
});

it('el costo de los productos dice cuántos trae el pack', () => {
    // Facturas reales del pack OFF aerosol ($4.44) + spray ($3.30).
    expect([21.42, 42.82, 44.07, 64.86].map(p => unidadesPorCosto(p, [4.44, 3.3]))).toEqual([3, 6, 6, 9]);
    expect(unidadesPorCosto(8.6, [5.6725])).toBe(2);
    expect(unidadesPorCosto(5.6, [5.6725])).toBe(null);   // uno solo: no hay nada que separar
    expect(unidadesPorCosto(44, [4.44, undefined])).toBe(null);
});
