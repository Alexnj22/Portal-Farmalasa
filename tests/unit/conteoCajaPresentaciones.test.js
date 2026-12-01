import { describe, it, expect } from 'vitest';
import { elegirPresentacionDeCarga } from '../../supabase/functions/_shared/erp-ajuste-conteo.ts';
import { porFechaDelReporte } from '../../supabase/functions/_shared/erp-corregir-vence.ts';

// Conteo total de Bodega, 2026-12-01: las fechas se leían en la presentación
// de cada fila y las cargas iban en unidades.
describe('porFechaDelReporte', () => {
    it('suma cada fecha en unidades base, no en cajas', () => {
        const payload = { inventario: [
            { id_producto: '389', detalles: [
                { fecha_vencimiento: '2030-10-01', cantidad: '5', detalle: '1x100' },
                { fecha_vencimiento: '2030-08-01', cantidad: '3', detalle: '1x100' },
                { fecha_vencimiento: '2030-08-01', cantidad: '8', detalle: '1x1' },
            ] },
            { id_producto: '2590', detalles: [{ fecha_vencimiento: '2030-09-01', cantidad: '1', detalle: '1x8' }] },
        ] };
        expect(porFechaDelReporte(payload, 389)).toEqual({ '2030-10-01': 500, '2030-08-01': 308 });
        expect(porFechaDelReporte(payload, 2590)).toEqual({ '2030-09-01': 8 });
    });
    it('sin fecha y sin detalle cuentan como de a uno', () => {
        const payload = { inventario: [{ id_producto: 7, detalles: [{ fecha_vencimiento: '0000-00-00', cantidad: 2 }] }] };
        expect(porFechaDelReporte(payload, 7)).toEqual({ '': 2 });
        expect(porFechaDelReporte(payload, 8)).toEqual({});
    });
});

describe('elegirPresentacionDeCarga', () => {
    const p = (id, unidad) => ({ id, costo: '1', precio: '2', unidad: String(unidad) });
    it('prefiere la de una unidad', () => {
        expect(elegirPresentacionDeCarga([p('a', 30), p('b', 1)], [7])?.id).toBe('b');
    });
    it('sin la de una, la más chica que divide exacto (ASMONT: bolsa 30, caja 90)', () => {
        expect(elegirPresentacionDeCarga([p('caja', 90), p('bolsa', 30)], [30, 90])?.id).toBe('bolsa');
        expect(elegirPresentacionDeCarga([p('caja', 90), p('bolsa', 30)], [90])?.id).toBe('bolsa');
    });
    it('si ninguna divide, no carga', () => {
        expect(elegirPresentacionDeCarga([p('caja', 90), p('bolsa', 30)], [45])).toBeNull();
        expect(elegirPresentacionDeCarga([], [1])).toBeNull();
    });
});
