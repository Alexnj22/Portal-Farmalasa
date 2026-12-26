// Lo que decide el cobro del mostrador sobre lo que quedó guardado (2026-12-24):
// el reintento con otra forma de pago y el copago de Mapfre que viaja con el cobro.
import { describe, it, expect } from 'vitest';
import { copagoDelCobro, copagoEnRespuesta, esOtraForma, esOtroCopago, guardadaCon, ingresoDelCopago } from '../../supabase/functions/_shared/cobroGuardado.ts';

const BASE = 'https://x.supabase.co/storage/v1/object/public/payment-proofs/bolsas/4/';
const tarjeta = (d = {}) => ({ terminal: 'T1', boleta: '018', ...d });
const fila = (pago, detalle = {}, otros = {}) => ({ pago, detalle, total: 12.5, ...otros });
const pide = (pago, detalle = {}, mixto = null) => ({ pago, detalle, mixto });

describe('esOtraForma: terminar un cobro guardado con lo que de verdad quedó', () => {
    it('la misma forma y los mismos datos no es otra', () => {
        expect(esOtraForma(fila('contado'), pide('contado'))).toBe(false);
        expect(esOtraForma(fila('tarjeta', tarjeta({ voucher: { foto: 'x' }, ultimos4: '1234' })), pide('tarjeta', tarjeta()))).toBe(false);
        expect(esOtraForma(fila('transferencia', { banco: 'Agrícola', referencia: ' 55 ' }), pide('transferencia', { banco: 'AGRÍCOLA', referencia: '55' }))).toBe(false);
    });
    it('una fila vieja sin forma es contado', () => {
        expect(esOtraForma(fila(null, null), pide('contado'))).toBe(false);
        expect(esOtraForma(fila(null, null), pide('tarjeta', tarjeta()))).toBe(true);
    });
    it.each([
        ['otra forma', fila('tarjeta', tarjeta()), pide('contado')],
        ['otra boleta', fila('tarjeta', tarjeta()), pide('tarjeta', tarjeta({ boleta: '019' }))],
        ['otro POS', fila('tarjeta', tarjeta()), pide('tarjeta', tarjeta({ terminal: 'T2' }))],
        ['otra referencia', fila('transferencia', { banco: 'A', referencia: '1' }), pide('transferencia', { banco: 'A', referencia: '2' })],
        ['crédito simple contra mixto', fila('credito'), pide('credito', {}, [{ pago: 'contado', monto: 5 }, { pago: 'credito', monto: 0 }])],
    ])('%s sí es otra', (_n, f, p) => expect(esOtraForma(f, p)).toBe(true));

    const mixto = (efectivo, conTarjeta, d = tarjeta()) => [{ pago: 'contado', monto: efectivo }, { pago: 'tarjeta', monto: conTarjeta, detalle: d }];
    it('mixto: cuenta el reparto y no el orden ni lo recibido', () => {
        const f = fila('credito', { mixto: mixto(2.5, 10) });
        expect(esOtraForma(f, pide('credito', {}, [...mixto(2.5, 10)].reverse()))).toBe(false);
        expect(esOtraForma(f, pide('credito', {}, [{ pago: 'contado', monto: 2.5, recibido: 5, vuelto: 2.5 }, mixto(0, 10)[1]]))).toBe(false);
        expect(esOtraForma(f, pide('credito', {}, mixto(3.5, 9)))).toBe(true);
        expect(esOtraForma(f, pide('credito', {}, mixto(2.5, 10, tarjeta({ boleta: '9' }))))).toBe(true);
    });
    it('dice con qué quedó sin la foto ni la lectura', () => {
        expect(guardadaCon(fila('tarjeta', tarjeta({ voucher: { foto: 'x' }, ultimos4: '1234' })))).toEqual({ pago: 'tarjeta', total: 12.5, terminal: 'T1', boleta: '018' });
        expect(guardadaCon(fila('credito', { mixto: mixto(2.5, 10) }))).toEqual({ pago: 'mixto', total: 12.5,
            mixto: [{ pago: 'contado', monto: 2.5 }, { pago: 'tarjeta', monto: 10, terminal: 'T1', boleta: '018' }] });
    });
});

describe('esOtroCopago: al terminar vale el copago guardado', () => {
    const conCopago = (c) => fila('credito', {}, { copago: { asegurado_id: 77, monto: 2.5, ...c } });
    const pide2 = (formaPago, otros = {}) => ({ monto: 2.5, formaPago, ...otros });
    it('de efectivo a tarjeta, otra boleta u otro monto sí es otro', () => {
        expect(esOtroCopago(conCopago({ forma_pago: 'EFECTIVO' }), pide2('TARJETA', { boleta: '018' }))).toBe(true);
        expect(esOtroCopago(conCopago({ forma_pago: 'TARJETA', boleta: '018' }), pide2('TARJETA', { boleta: '019' }))).toBe(true);
        expect(esOtroCopago(conCopago({ forma_pago: 'EFECTIVO' }), pide2('EFECTIVO', { monto: 3 }))).toBe(true);
        expect(esOtroCopago(fila('credito'), pide2('EFECTIVO'))).toBe(true);
    });
    it('el mismo no, y sin copago en el pedido no se juzga', () => {
        expect(esOtroCopago(conCopago({ forma_pago: 'EFECTIVO' }), pide2('EFECTIVO', { boleta: null }))).toBe(false);
        expect(esOtroCopago(conCopago({ forma_pago: 'TARJETA', boleta: '018' }), pide2('TARJETA', { boleta: ' 018 ' }))).toBe(false);
        expect(esOtroCopago(conCopago({ forma_pago: 'EFECTIVO' }), undefined)).toBe(false);
    });
    it('lo guardado dice el copago y su forma, sin la foto', () => {
        expect(guardadaCon(conCopago({ forma_pago: 'TARJETA', boleta: '018', foto_url: 'x', lectura: { a: 1 } })))
            .toEqual({ pago: 'credito', total: 12.5, copago: { monto: 2.5, forma_pago: 'TARJETA', boleta: '018' } });
        expect(guardadaCon(fila('contado'))).not.toHaveProperty('copago');
    });
});

describe('copagoDelCobro: manda la venta, no la pantalla', () => {
    const venta = { copago: { pct: 20, monto: 2.5 }, asegurado: { id: 77, name: 'A' } };
    const efectivo = { asegurado_id: 77, monto: 2.5, foto_url: null, formaPago: 'EFECTIVO' };
    const conTarjeta = { asegurado_id: 77, monto: 2.5, formaPago: 'TARJETA', foto_url: `${BASE}v.jpg`, comprobanteTotal: 2.5, boleta: '018', lectura: { a: 1 }, motivoSinComprobante: '' };

    it('sin copago en la venta no guarda nada, y si la pantalla lo manda no cobra', () => {
        expect(copagoDelCobro({}, undefined, BASE)).toEqual({ copago: null, estado: null });
        expect(copagoDelCobro(null, null, BASE)).toEqual({ copago: null, estado: null });
        expect(copagoDelCobro({}, efectivo, BASE).error).toMatch(/No se cobró/);
    });
    it('una pantalla vieja no lo manda: queda por anotar a mano, no se pierde', () => {
        expect(copagoDelCobro(venta, undefined, BASE)).toEqual({ copago: { asegurado_id: 77, monto: 2.5 }, estado: 'falta' });
    });
    it('efectivo y tarjeta completos quedan pendientes', () => {
        expect(copagoDelCobro(venta, efectivo, BASE)).toEqual({ estado: 'pendiente', copago: { asegurado_id: 77, monto: 2.5, forma_pago: 'EFECTIVO' } });
        const r = copagoDelCobro(venta, conTarjeta, BASE);
        expect(r.estado).toBe('pendiente');
        expect(r.copago).toMatchObject({ forma_pago: 'TARJETA', comprobante_total: 2.5, boleta: '018', foto_url: `${BASE}v.jpg`, lectura: { a: 1 } });
    });
    it('sin foto pasa sólo con su motivo', () => {
        const sin = { ...conTarjeta, foto_url: null };
        expect(copagoDelCobro(venta, sin, BASE).error).toMatch(/faltan datos/);
        expect(copagoDelCobro(venta, { ...sin, motivoSinComprobante: 'No imprimió' }, BASE).copago).toMatchObject({ foto_url: null, lectura: null, motivo_sin_comprobante: 'No imprimió' });
    });
    it.each([
        ['otro monto', { ...efectivo, monto: 2 }],
        ['monto ilegible', { ...efectivo, monto: 'x' }],
        ['otro asegurado', { ...efectivo, asegurado_id: 5 }],
        ['sin forma', { ...efectivo, formaPago: undefined }],
        ['foto de otra sucursal', { ...conTarjeta, foto_url: BASE.replace('/4/', '/5/') + 'v.jpg' }],
        ['foto que se sale de la carpeta', { ...conTarjeta, foto_url: `${BASE}../5/v.jpg` }],
        ['comprobante menor que el copago', { ...conTarjeta, comprobanteTotal: 1 }],
    ])('%s: no cobra', (_n, p) => expect(copagoDelCobro(venta, p, BASE).error).toBeTruthy());
});

describe('lo que se contesta y lo que se anota', () => {
    it('apartado se ve como pendiente; resuelto sin cobro o sin copago, nada', () => {
        const f = { copago: { monto: 2.5, forma_pago: 'EFECTIVO' }, copago_aviso: null };
        expect(copagoEnRespuesta({ ...f, copago_estado: 'anotando' })).toEqual({ estado: 'pendiente', monto: 2.5, forma_pago: 'EFECTIVO', aviso: null });
        expect(copagoEnRespuesta({ ...f, copago_estado: 'anotado' }).estado).toBe('anotado');
        expect(copagoEnRespuesta({ ...f, copago_estado: 'sin_cobro' })).toBeNull();
        expect(copagoEnRespuesta({})).toBeNull();
    });
    it('el ingreso sale entero de la fila apartada, con una clave por preventa', () => {
        expect(ingresoDelCopago({ branch_id: 4, invoice_id: 9, clave: 'copago-3', dia: '2026-12-24', copago: { asegurado_id: 77, monto: 2.5, forma_pago: 'EFECTIVO' } }))
            .toMatchObject({ accion: 'ingreso', automatico: true, tipo: 'MAPFRE', sala: 4, monto: 2.5, clave_envio: 'copago-3', dia_caja: '2026-12-24',
                mapfre: { invoice_id: 9, customer_id: 77 }, forma_pago: 'EFECTIVO', foto_url: null });
    });
});
