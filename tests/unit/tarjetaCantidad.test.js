import { describe, expect, it } from 'vitest';
import { cantidadConUnidad, cuantasDe } from '@nucleo/utils/tarjetaDeSolicitud';

describe('cantidad con su unidad en la tarjeta de una solicitud', () => {
    it('dice el singular con una y el plural con varias', () => {
        expect(cantidadConUnidad({ cantidad: 1, presentacion_tipo: 'CAJA' })).toBe('1 caja');
        expect(cantidadConUnidad({ cantidad: 5, presentacion_tipo: 'CAJA' })).toBe('5 cajas');
    });
    it('respeta el número de la presentación y lo que ya viene en plural', () => {
        expect(cantidadConUnidad({ cantidad: 5, presentacion_tipo: 'BLISTER X 10' })).toBe('5 blísteres x 10');
        expect(cantidadConUnidad({ cantidad: 2, presentacion_tipo: 'TABLETAS' })).toBe('2 tabletas');
    });
    it('el plural de «loción» pierde la tilde', () => {
        expect(cantidadConUnidad({ cantidad: 2, presentacion_tipo: 'LOCIÓN' })).toBe('2 lociones');
    });
    it('pregunta «cuántas» o «cuántos» según la presentación', () => {
        for (const p of ['CAJA', 'CAJA X 10', 'UNIDAD', 'GOTAS', 'TABLETAS', 'BOLSA', 'LOCIÓN', '']) expect(cuantasDe(p), p).toBe('cuántas');
        for (const p of ['FRASCO', 'BLISTER X 10', 'SOBRE', 'VIAL']) expect(cuantasDe(p), p).toBe('cuántos');
    });
    it('sin cantidad o sin presentación no inventa', () => {
        expect(cantidadConUnidad({ presentacion_tipo: 'CAJA' })).toBe('? caja');
        expect(cantidadConUnidad({ cantidad: 3 })).toBe('3');
    });
});
