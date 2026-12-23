import { describe, expect, it } from 'vitest';
import { elegirPresentacion, ID_NUEVA, quedaDelPrecio } from '../../supabase/functions/_shared/presentacionDeLaCompra.ts';

const lote = (existencia, vineta, vineta_confirmada = true, vineta_unidades = 1) => ({ existencia, vineta, vineta_unidades, vineta_confirmada });
const p = (id, precio, mas = {}) => ({ id, unidad: 1, precio, nombre: 'CAJA', ...mas });
const elegir = (candidatas, vineta, lotes, mas = {}) => elegirPresentacion({ candidatas, base: candidatas[0].id, vineta, lotes, ...mas });

describe('en qué presentación entra la compra', () => {
    it('Ultra Doceplex: con una de $9.75 ya puesta, entra ahí y no toca la de $7.51', () => {
        const r = elegir([p('38', 7.51), p('9', 9.75)], 9.75, [lote(5, 7.51)]);
        expect([r.como, r.id]).toEqual(['igual', '9']);
    });
    it('sin existencia del precio viejo, actualiza la que hay', () => {
        expect(elegir([p('1', 9.42)], 9.71, []).como).toBe('actualiza');
        expect(elegir([p('1', 9.42)], 9.71, [lote(3, 9.71)]).id).toBe('1');
    });
    it('con existencia del precio viejo, usa la que ya se agotó', () => {
        const r = elegir([p('1', 9.42), p('2', 8)], 9.71, [lote(3, 9.42)]);
        expect([r.como, r.id]).toEqual(['reutiliza', '2']);
    });
    it('sin otra agotada, muestra la oculta antes de crear', () => {
        const l = [lote(3, 9.42)];
        expect(elegir([p('1', 9.42), p('7', 5, { oculta: true })], 9.71, l)).toMatchObject({ como: 'muestra', id: '7' });
        expect(elegir([p('1', 9.42)], 9.71, l)).toMatchObject({ como: 'crea', id: ID_NUEVA });
    });
    it('vale igual cuando el precio baja', () => {
        expect(elegir([p('1', 9.71)], 9.42, [lote(3, 9.71)]).como).toBe('crea');
    });
    it('si no se sabe, pregunta y no decide', () => {
        expect(elegir([p('1', 9.42)], 9.71, [lote(3, 9.42, false)])).toMatchObject({ como: 'pregunta', id: null });
        expect(elegir([p('1', 9.42)], 9.71, null).como).toBe('pregunta');
    });
    it('pregunta con la cantidad, y contestar decide', () => {
        const c = [p('1', 7.51), p('2', 7)], l = [lote(14, 7.51, false)];
        const r = elegir(c, 9.75, l);
        expect(r.motivo).toBe('Quedan 14 en existencia. ¿Son del precio de $7.51?');
        expect(r.pregunta).toEqual({ precio: 7.51, unidades: 14 });
        expect(elegir(c, 9.75, l, { quedan: { '7.51': false } })).toMatchObject({ como: 'reutiliza', id: '1' });
        // Con «sí», pregunta por la otra antes de crear una más.
        expect(elegir(c, 9.75, l, { quedan: { '7.51': true } }).pregunta.precio).toBe(7);
        expect(elegir(c, 9.75, l, { quedan: { '7.51': true, '7.00': true } }).como).toBe('crea');
        expect(elegir([p('1', 7.51)], 9.75, [lote(1, 7.51, false)]).motivo).toBe('Queda 1 en existencia. ¿Es del precio de $7.51?');
        // Lo confirmado no se discute.
        expect(elegir([p('1', 7.51)], 9.75, [lote(2, 7.51)], { quedan: { '7.51': false } }).como).toBe('crea');
    });
    it('una confirmada a otro precio no tapa las que están sin confirmar', () => {
        expect(elegir([p('1', 9.42)], 9.71, [lote(3, 9.71), lote(2, 9.42, false)]).como).toBe('pregunta');
    });
    it('manda lo que elige quien carga', () => {
        const c = [p('1', 9.42), p('2', 8)], l = [lote(3, 9.42, false)];
        expect(elegir(c, 9.71, l, { pedida: '1' })).toMatchObject({ como: 'elegida', id: '1' });
        expect(elegir(c, 9.71, l, { pedida: ID_NUEVA }).como).toBe('crea');
        // Una que ya no existe no cuenta como elección.
        expect(elegir(c, 9.71, l, { pedida: '99' }).como).toBe('pregunta');
        // Crear otra con un precio que ya está sería duplicarla.
        expect(elegir(c, 9.42, l, { pedida: ID_NUEVA })).toMatchObject({ como: 'igual', id: '1' });
    });
    it('sin viñeta escrita no cambia nada, y avisa si hay varias', () => {
        expect(elegir([p('1', 9.42)], null, []).como).toBe('unica');
        expect(elegir([p('1', 9.42), p('2', 8)], null, [])).toMatchObject({ como: 'sin_vineta', id: '1' });
    });
    it('compara la viñeta en el tamaño de la presentación', () => {
        // Caja de 30 a $30.00 = $1.00 la unidad.
        expect(quedaDelPrecio(30, 30, [lote(60, 1)]).queda).toBe('queda');
        expect(quedaDelPrecio(1, 1, [lote(60, 30, true, 30)]).queda).toBe('queda');
        expect(quedaDelPrecio(9.42, 1, [lote(1, 9.43)]).queda).toBe('agotado');
    });
});
