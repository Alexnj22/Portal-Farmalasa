import { problemaDelPago } from '@nucleo/utils/cobroDeCaja';
import { describe, expect, it } from 'vitest';
import { motivoDePos, posAceptado, posUnico, repartirPos, rotuloDePos } from '@nucleo/utils/posDeTarjeta';

describe('el POS de tarjeta en Mantenimiento', () => {
    it('pide 8 dígitos y banco', () => {
        expect(motivoDePos('0030660', 'DAVIVIENDA')).toMatch('8 dígitos');
        expect(motivoDePos('00306603', '')).toBe('Elige el banco.');
        expect(motivoDePos('0030 6603', 'DAVIVIENDA')).toBeNull();
    });
    it('se lee con el nombre del banco, y uno desconocido con el suyo', () => {
        expect(rotuloDePos({ entidad: 'ATLANTIDA', terminal: '50013530' })).toBe('Atlántida · 50013530');
        expect(rotuloDePos({ entidad: 'OTRO', terminal: '1' })).toBe('OTRO · 1');
    });
});

describe('el POS al cobrar con tarjeta', () => {
    const f = (terminal, branch_id, entidad, uso) => ({ terminal, branch_id, entidad, uso });
    const filas = [
        f('60348001', 28, 'PROMERICA', 'corresponsal'), f('60491001', 28, 'PROMERICA', 'tarjeta'), f('50013530', 28, 'ATLANTIDA', 'tarjeta'),
        f('60347001', 27, 'PROMERICA', 'corresponsal'), f('00306603', 27, 'DAVIVIENDA', 'tarjeta'),
    ];
    it('el Promerica sale una vez, de último y con el número del voucher', () => {
        const r = repartirPos(filas, 28);
        expect(r.propias.map((x) => x.terminal)).toEqual(['50013530', '60491001']);
        expect(r.escribePromerica).toBeNull();
    });
    it('si no se sabe su número de tarjeta, se escribe', () => {
        const r = repartirPos(filas, 27);
        expect(r.propias.map((x) => x.terminal)).toEqual(['00306603']);
        expect(r.escribePromerica).toBe('60347001');
    });
    it('el servidor acepta el escrito sólo donde falta, con 8 dígitos y que no sea de otra sucursal', () => {
        expect(posAceptado(filas, 27, '60499001')).toBe(true);
        expect(posAceptado(filas, 27, '60347001')).toBe(false); // el suyo de servicios
        expect(posAceptado(filas, 27, '60348001')).toBe(false); // el de servicios de otra
        expect(posAceptado(filas, 27, '6049900')).toBe(false);
        expect(posAceptado(filas, 27, '60499007')).toBe(false); // no tiene la forma del Promerica
        expect(posAceptado(filas, 27, '00306608')).toBe(false);
        expect(posAceptado(filas, 28, '60499001')).toBe(false); // ya tiene el suyo
        expect(posAceptado(filas, 28, '60348001')).toBe(false);
        expect(posAceptado(filas, 28, '00306603')).toBe(true); // el de otra sucursal, registrado
    });
    it('sale elegido sólo si hay un aparato, no si además está el Promerica por escribir', () => {
        expect(posUnico(repartirPos(filas, 27))).toBeNull();
        expect(posUnico(repartirPos([f('69876001', 29, 'PROMERICA', 'corresponsal'), f('69843001', 29, 'PROMERICA', 'tarjeta')], 29))).toBe('69843001');
        expect(posUnico(null)).toBeNull();
    });
    it('escrito a medias no deja cobrar', () => {
        const d = { escrito: '60347001', boleta: '12', ultimos4: '1234', autorizacion: 'A1B2C3' };
        expect(problemaDelPago({ pago: 'tarjeta', total: 10, detalle: { ...d, terminal: '6049' } })).toMatch('Revisa el número');
        expect(problemaDelPago({ pago: 'tarjeta', total: 10, detalle: { ...d, terminal: '60347001' } })).toMatch('es el de servicios');
        expect(problemaDelPago({ pago: 'tarjeta', total: 10, detalle: { ...d, terminal: '60499001' } })).toBeNull();
    });
});
