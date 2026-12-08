// Aviso de viñetas que conviven al cargar una compra (2026-12-08): primero se
// vende lo que vence antes, sin importar el precio.
import { describe, it, expect } from 'vitest';
import { avisoDeVinetas } from '@nucleo/utils/cargaDeCompra.js';

const lote = (vineta, unidades, existencia, vence) => ({ vineta, vineta_unidades: unidades, existencia, vence });

describe('avisoDeVinetas', () => {
    it('sin otro precio en existencia, no avisa', () => {
        expect(avisoDeVinetas([lote(3.5, 1, 300, '2027-05-01')], { venta: '3.50', factor: 1 })).toBeNull();
        expect(avisoDeVinetas([], { venta: '3.75', factor: 1 })).toBeNull();
        expect(avisoDeVinetas([lote(3.5, 1, 300, '2027-05-01')], { venta: '', factor: 1 })).toBeNull();
    });

    it('dice cuánto hay a cada precio y que primero sale el que vence antes', () => {
        const a = avisoDeVinetas([lote(3.5, 1, 300, '2027-05-01')], { venta: '3.75', factor: 1, vence: '2028-03' });
        expect(a.lineas).toEqual(['En existencia: 300 u. a $3.50 · vence 05/2027', 'Este lote: $3.75 · vence 03/2028']);
        expect(a.cierre).toBe('Primero se vende el de $3.50: vence antes.');
        expect(a.precio).toBe('El precio se queda en $3.50 y sube solo a $3.75 cuando se acabe.');
    });

    it('con dos presentaciones del mismo tamaño no se retiene el precio', () => {
        const a = avisoDeVinetas([lote(17, 1, 15, '2027-05-01')], { venta: '18.26', factor: 1, vinetas: [{ factor: 1 }, { factor: 1 }] });
        expect(a.lineas[0]).toBe('En existencia: 15 u. a $17.00 · vence 05/2027');
        expect(a.precio).toBeNull();
    });

    it('una viñeta más barata no retiene nada', () => {
        const a = avisoDeVinetas([lote(3.75, 1, 10, '2027-05-01')], { venta: '3.50', factor: 1 });
        expect(a.precio).toBeNull();
    });

    it('si el lote nuevo vence antes, sale primero aunque sea más caro', () => {
        const a = avisoDeVinetas([lote(3.5, 1, 300, '2028-09-01')], { venta: '3.75', factor: 1, vence: '2027-01' });
        expect(a.cierre).toBe('Primero se vende este lote de $3.75: vence antes.');
    });

    it('compara en la presentación que se carga (caja de 80 contra unidad)', () => {
        expect(avisoDeVinetas([lote(28.26, 80, 56, '2029-03-01')], { venta: '28.26', factor: 80 })).toBeNull();
        const a = avisoDeVinetas([lote(28.26, 80, 56, '2029-03-01')], { venta: '0.40', factor: 1 });
        expect(a.lineas[0]).toBe('En existencia: 56 u. a $0.35 · vence 03/2029');
        expect(a.cierre).toBe('Primero se vende el que vence antes.');
    });
});
