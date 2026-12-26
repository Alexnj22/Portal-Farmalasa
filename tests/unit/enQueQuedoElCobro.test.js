import { describe, expect, it } from 'vitest';
import { casoDelCobro, casoDelEstado, copagoEnTexto, hayVoucher, llevaTarjeta, queHacer, renglonesDeLoGuardado } from '@nucleo/utils/enQueQuedoElCobro';
import { ayudaDe, dondeSeResuelve, opcionesDe, textoDeLoResuelto } from '@nucleo/utils/pendientesDeCaja';
import { esReserva, queToca, ticketAbierto } from '../../src/components/timeclock/datosDeLaCola';

describe('en qué quedó el cobro', () => {
    it('sólo NO_SE_COBRO asegura que no', () => {
        expect(casoDelCobro({ ok: true })).toBe('cobrada');
        expect(casoDelCobro({ ok: false, codigo: 'NO_SE_COBRO' })).toBe('sin_cobro');
        expect(casoDelCobro({ ok: false, codigo: 'EN_CURSO' })).toBe('en_curso');
        expect(casoDelCobro({ ok: false, codigo: 'GUARDADA' })).toBe('guardada');
        for (const r of [undefined, null, {}, { ok: false }, { ok: false, codigo: 'toString' }, { ok: false, codigo: 'NUEVO' }]) expect(casoDelCobro(r)).toBe('no_se_sabe');
    });
    it('al revisar: no poder leer no es una respuesta, y un estado nuevo es «no se sabe»', () => {
        expect(casoDelEstado({ ok: false })).toBeNull();
        expect(casoDelEstado({ ok: true, estado: 'sin_cobro' })).toBe('sin_cobro');
        expect(casoDelEstado({ ok: true, estado: 'raro' })).toBe('no_se_sabe');
    });
    it('dice con qué quedó guardada', () => {
        expect(renglonesDeLoGuardado({ pago: 'transferencia', banco: 'Agrícola', referencia: '88' })).toEqual(['Transferencia · Agrícola · referencia 88']);
        expect(renglonesDeLoGuardado({ pago: 'mixto', mixto: [{ pago: 'contado', monto: 5 }, { pago: 'tarjeta', monto: 3, boleta: '7' }, { pago: 'credito', monto: 0 }] }))
            .toEqual(['Efectivo · $5.00', 'Tarjeta · $3.00 · boleta 7', 'Crédito']);
        expect(llevaTarjeta('mixto', [{ pago: 'tarjeta' }])).toBe(true);
        expect(llevaTarjeta('contado', [{ pago: 'tarjeta' }])).toBe(false);
    });
    it('con tarjeta, lo primero es no pasarla otra vez', () => {
        for (const caso of ['no_se_sabe', 'en_curso']) expect(queHacer({ caso, tarjeta: true })[0]).toContain('No pases otra vez la tarjeta');
    });
});

describe('el copago con que quedó guardada', () => {
    it('dice el monto y cómo se pagó', () => {
        expect(copagoEnTexto({ monto: 2.34, forma_pago: 'TARJETA', boleta: '001234' })).toBe('$2.34 · Tarjeta · boleta 001234');
        expect(copagoEnTexto({ monto: 2.34, forma_pago: 'EFECTIVO' })).toBe('$2.34 · Efectivo');
        expect(copagoEnTexto({ monto: 2.34, forma_pago: null })).toBe('$2.34 · sin forma de pago');
        expect(copagoEnTexto(null)).toBeNull();
        expect(copagoEnTexto({ monto: 0, forma_pago: 'EFECTIVO' })).toBeNull();
    });
});

describe('el copago de Mapfre en los pendientes', () => {
    it('dice dónde se anota y con qué palabras se resuelve', () => {
        expect(dondeSeResuelve({ clase: 'copago_mapfre', donde: 'automatico', aviso: 'Se anota solo cuando llegue la factura.' }, false)).toBe('Se anota solo cuando llegue la factura.');
        expect(dondeSeResuelve({ clase: 'copago_mapfre', donde: 'pago_mapfre' }, false)).toBe('Anótalo en Mi caja, en Pago de Mapfre.');
        expect(dondeSeResuelve({ clase: 'copago_mapfre', donde: 'resolver', aviso: 'x' }, true)).toBeNull();
        expect(opcionesDe('copago_mapfre').map((o) => o.label)).toEqual(['Ya está anotado', 'No pagó']);
        expect(ayudaDe('copago_mapfre')).toContain('no anota dinero');
        expect(ayudaDe('cobro_mostrador')).toBeNull();
        expect(textoDeLoResuelto({ clase: 'copago_mapfre', queda: 'sin_cobro' })).toBe('Quedó sin copago.');
        expect(textoDeLoResuelto({ clase: 'cobro_mostrador', queda: 'sin_cobro' })).toBe('Ya se puede cobrar de nuevo.');
    });
});

describe('una reserva en la cola', () => {
    const cola = [{ id: 1, referencia: '10', origen: 'reserva', estado: 'viva', enviada_at: new Date(0).toISOString() }, { id: 2, referencia: '11', origen: 'directa', estado: 'viva', enviada_at: new Date(0).toISOString() }];
    it('no se abre para cobrar ni se propone', () => {
        expect(cola.map(esReserva)).toEqual([true, false]);
        expect(esReserva({ id: 3 })).toBe(false);
        expect(ticketAbierto({ elegida: 1, cola, fijo: null })).toBeNull();
        expect(queToca({ estado: { abierta: true, turno_corriendo: true }, cola, ahora: 1e6 })[0].ir.ticket).toBe(2);
    });
});

describe('el voucher que ya se tomó', () => {
    const copago = { forma: 'TARJETA', foto: null, numero: '' };
    it('a crédito con el copago en tarjeta: vale su foto o su boleta', () => {
        expect(hayVoucher({ pago: 'credito', copago: { ...copago, numero: '001234' } })).toBe(true);
        expect(hayVoucher({ pago: 'credito', copago: { ...copago, foto: {} } })).toBe(true);
        expect(hayVoucher({ pago: 'credito', copago })).toBe(false);
        expect(hayVoucher({ pago: 'credito', copago: { ...copago, forma: 'TRANSFERENCIA', numero: '99' } })).toBe(false);
        expect(hayVoucher({ pago: 'credito', copago: null })).toBe(false);
    });
    it('el del pago principal, solo o en mixto, sigue valiendo', () => {
        expect(hayVoucher({ pago: 'tarjeta', detalle: { boleta: '1' } })).toBe(true);
        expect(hayVoucher({ pago: 'mixto', partes: [{ pago: 'contado' }, { pago: 'tarjeta', detalle: { foto: 'u' } }] })).toBe(true);
        expect(hayVoucher({ pago: 'contado', detalle: { boleta: '1' } })).toBe(false);
    });
});
