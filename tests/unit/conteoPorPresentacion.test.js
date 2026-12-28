import { describe, expect, it } from 'vitest';
import { deMayorAMenor, lineasPorPresentacion, repetidasEnLaHoja, sinUnidadSuelta, textoDeLoContado, unidadesContadas } from '@nucleo/utils/conteoPorPresentacion';

const PRES = [{ value: '1', label: 'UNIDAD', factor: 1 }, { value: '2', label: 'BLISTER', factor: 10 }, { value: '3', label: 'CAJA', factor: 100 }];
const armar = (x) => lineasPorPresentacion({ presentaciones: deMayorAMenor(PRES), clave: (v) => `k${v}`, base: { lote: 'A1', vence: '2027-08-01' }, ...x });

describe('contar varias presentaciones a la vez', () => {
    it('una línea por presentación con cantidad, cada una con su clave y lo común igual', () => {
        const l = armar({ cantidades: { 3: '2', 2: '3', 1: '' }, precioDe: '2', vineta: 4.5, costo: 0.1, costoNuestro: 0.2 });
        expect(l).toEqual([
            { lote: 'A1', vence: '2027-08-01', clave: 'k3', presentacion: 'CAJA', factor: 100, cantidad: 2, vineta: null, costo: 0.1, costoNuestro: 0.2 },
            { lote: 'A1', vence: '2027-08-01', clave: 'k2', presentacion: 'BLISTER', factor: 10, cantidad: 3, vineta: 4.5, costo: 0, costoNuestro: 0 },
        ]);
        expect(textoDeLoContado(l)).toBe('2 caja × 100 y 3 blister × 10');
    });
    it('el total va en unidades', () => {
        expect(unidadesContadas(PRES, { 3: '2', 2: '3', 1: '4' })).toBe(234);
        expect(unidadesContadas(null, {})).toBe(0);
    });
    it('el mismo lote otra vez se avisa; otro lote u otra presentación, no', () => {
        const antes = armar({ cantidades: { 3: '2' } });
        expect(repetidasEnLaHoja(armar({ cantidades: { 3: '1', 2: '5' } }), antes).map((l) => l.presentacion)).toEqual(['CAJA']);
        expect(repetidasEnLaHoja(armar({ cantidades: { 3: '1' }, base: { lote: 'B2', vence: '2027-08-01' } }), antes)).toEqual([]);
    });
    it('sin presentación de una unidad lo suelto no se puede contar', () => {
        expect(sinUnidadSuelta(PRES)).toBe(false);
        expect(sinUnidadSuelta(PRES.slice(1))).toBe(true);
        expect(sinUnidadSuelta([])).toBe(false);
    });
});
