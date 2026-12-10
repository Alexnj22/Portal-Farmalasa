import { describe, expect, it } from 'vitest';
import { estadoDeNota, numeroDeNota, pendienteDeNota, sugeridosDeNota, unidadesTexto } from '@nucleo/utils/cargaDeCompra';

// Las frases de la nota de crédito automática (2026-12-10), las mismas en el
// portal y en la app. El caso es la 5058 de Cofarsal.
describe('nota de crédito automática', () => {
    it('el número corto de la nota', () => {
        expect(numeroDeNota('DTE-05-M001P001-000000000005058')).toBe('5058');
    });
    it('parcial hasta que estén todos', () => {
        expect(estadoDeNota({ estado: 'procesada', resueltos: 10, total: 13 })).toBe('Parcial: 10 de 13 productos resueltos');
        expect(estadoDeNota({ estado: 'procesada', resueltos: 13, total: 13 })).toBe('Completa · 13 de 13');
        expect(estadoDeNota({ estado: 'saliendo', resueltos: 3, total: 13 })).toBe('Saliendo…');
        expect(estadoDeNota({ estado: 'fallida', resueltos: 0, total: 0 })).toBe('No se pudo procesar');
    });
    it('qué le falta a un producto pendiente', () => {
        expect(pendienteDeNota({ motivo: 'El lote no coincide.' })).toBe('El lote no coincide.');
        expect(pendienteDeNota({ erroneo_id: 30, erroneo_estado: 'con_nota' })).toBe('Ligado a la nota: falta darle salida.');
        expect(pendienteDeNota({ erroneo_id: 30, erroneo_estado: 'sin_verificar' })).toBe('Falta comprobar si salió.');
        expect(pendienteDeNota({ erroneo_id: 30, erroneo_estado: 'por_mover' })).toBe('Ligado a la nota: falta pasarlo a vencidos.');
    });
    it('los sugeridos salen de los candidatos (Sterimar con el lote cruzado)', () => {
        const r = { sugeridos: [33], candidatos: [{ id: 33, lote: 'FE6239', unidades: 3 }, { id: 99, lote: 'X', unidades: 1 }] };
        expect(sugeridosDeNota(r).map((c) => c.id)).toEqual([33]);
        expect(sugeridosDeNota({})).toEqual([]);
    });
    it('unidades en singular y plural', () => {
        expect(unidadesTexto(1)).toBe('1 unidad');
        expect(unidadesTexto(100)).toBe('100 unidades');
    });
});
