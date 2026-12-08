import { describe, expect, it } from 'vitest';
import { accionDeVencimiento, limiteDeDevolucionAlProveedor, listaDeVencimientos } from '@nucleo/utils/vencimientos';

const HOY = '2026-12-08';
const pol = (meses, devolutivo = true) => ({ proveedor: 'X', meses_devolucion: meses, es_devolutivo: devolutivo });

describe('vencimientos por lote', () => {
    it('Bodega devuelve al proveedor antes de que falten los meses de la política', () => {
        expect(limiteDeDevolucionAlProveedor('2027-06-01', 5)).toBe('2027-01-01');
    });

    it('sucursal: mandar a Bodega cuando se acerca el límite (un mes antes que Bodega)', () => {
        // vence jun-2027, política 4 meses → límite de la sucursal 25-ene-2027
        const a = accionDeVencimiento({ vence: '2027-06-01', politica: pol(4), es_bodega: false }, HOY);
        expect(a.limite).toBe('2027-01-25');
        expect(a.accion).toBe('al_dia');
        const b = accionDeVencimiento({ vence: '2027-05-01', politica: pol(4), es_bodega: false }, HOY);
        expect(b.limite).toBe('2026-12-25');
        expect(b.accion).toBe('enviar');
    });

    it('pasado el límite queda fuera de plazo; pasada la fecha, vencido', () => {
        expect(accionDeVencimiento({ vence: '2027-02-01', politica: pol(3) }, HOY).accion).toBe('fuera_de_plazo');
        expect(accionDeVencimiento({ vence: '2026-11-01', politica: pol(3) }, HOY).accion).toBe('vencido');
    });

    it('bloqueado gana a todo', () => {
        expect(accionDeVencimiento({ vence: '2028-01-01', bloqueado: true, politica: pol(3) }, HOY).accion).toBe('bloqueado');
    });

    it('no devolutivo se reporta desde los 7 meses; sin política, desde los 90 días', () => {
        expect(accionDeVencimiento({ vence: '2027-06-01', politica: pol(null, false) }, HOY).accion).toBe('reportar');
        expect(accionDeVencimiento({ vence: '2027-02-01', politica: null }, HOY).accion).toBe('por_vencer');
        expect(accionDeVencimiento({ vence: '2027-06-01', politica: null }, HOY).accion).toBe('al_dia');
    });

    it('la lista quita lo que está en plazo y pone primero lo urgente', () => {
        const l = listaDeVencimientos([
            { nombre: 'A', vence: '2027-06-01', politica: null },
            { nombre: 'B', vence: '2027-02-01', politica: null },
            { nombre: 'C', vence: '2028-01-01', bloqueado: true },
        ], HOY);
        expect(l.map((f) => f.nombre)).toEqual(['C', 'B']);
    });
});
