import { describe, expect, it } from 'vitest';
import { abonosDelCredito, avisoDeReposicion, candidatosDeReposicion, carteraFiltrada, desdeLaLectura, pagadoPct, reservaDelAbono } from '@nucleo/utils/cartera';

describe('cartera', () => {
    it('pagado en %, acotado', () => {
        expect(pagadoPct({ total: 100, saldo: 25 })).toBe(75);
        expect(pagadoPct({ total: 0, saldo: 5 })).toBe(0);
        expect(pagadoPct({ total: 10, saldo: -5 })).toBe(100);
    });
    it('al día o leído hace', () => {
        const ahora = Date.parse('2026-10-02T12:00:00Z');
        expect(desdeLaLectura('2026-10-02T11:59:30Z', ahora)).toBe('Al día');
        expect(desdeLaLectura('2026-10-02T11:30:00Z', ahora)).toBe('Leído hace 30 min');
        expect(desdeLaLectura('2026-10-02T09:00:00Z', ahora)).toBe('Leído hace 3 h');
    });
    it('filtra por saldo y plazo, el más viejo primero', () => {
        const lista = [
            { cliente: 'ANA', saldo: 10, dias: 5, vencido: false },
            { cliente: 'LUIS', saldo: 0, dias: 90, vencido: false },
            { cliente: 'EVA', saldo: 3, dias: 40, vencido: true },
        ];
        expect(carteraFiltrada(lista).map(c => c.cliente)).toEqual(['EVA', 'ANA']);
        expect(carteraFiltrada(lista, { ver: 'VENCIDOS' }).map(c => c.cliente)).toEqual(['EVA']);
        expect(carteraFiltrada(lista, { ver: 'TODOS', busqueda: 'luis' }).map(c => c.cliente)).toEqual(['LUIS']);
    });
    it('ordena, filtra por vendedor y por vencer', () => {
        const lista = [
            { cliente: 'ANA', saldo: 10, dias: 5, vencido: false, vendedor_id: 1 },
            { cliente: 'EVA', saldo: 3, dias: 40, vencido: true, vendedor_id: 2 },
            { cliente: 'RUT', saldo: 50, dias: 27, vencido: false, vendedor_id: 1 },
        ];
        const nombres = (o) => carteraFiltrada(lista, o).map(c => c.cliente);
        expect(nombres({ orden: 'RECIENTES' })).toEqual(['ANA', 'RUT', 'EVA']);
        expect(nombres({ orden: 'SALDO' })).toEqual(['RUT', 'ANA', 'EVA']);
        expect(nombres({ vendedor: '1' })).toEqual(['RUT', 'ANA']);
        expect(nombres({ ver: 'POR_VENCER' })).toEqual(['RUT']);
    });
    it('abonos: la caja manda, el portal pone quién cobró', () => {
        const caja = [{ erp_id: 9, monto: 5, fecha: '2026-10-01' }, { erp_id: 10, monto: 5, fecha: '2026-10-02' }];
        const portal = [{ monto: 5, created_at: '2026-10-02T15:00:00Z', abonado_por: 'e1', cobrado_por: 'Ana' }];
        const r = abonosDelCredito(caja, portal);
        expect(r.map(a => [a.id, a.origen, a.cobrado_por])).toEqual([[9, 'caja', null], [10, 'portal', 'Ana']]);
        expect(abonosDelCredito(null, portal)[0].origen).toBe('portal');
    });
});

describe('candidatosDeReposicion', () => {
    const pendiente = { created_at: '2026-12-17T15:00:00Z', monto: 25, forma: 'Efectivo' };
    const origen = [
        { erp_id: '1', monto: 25, forma: 'EFECTIVO', fecha: '2026-12-17' },
        { erp_id: '2', monto: 25, forma: 'Efectivo', fecha: '2026-12-16' },
        { erp_id: '3', monto: 30, forma: 'Efectivo', fecha: '2026-12-18' },
        { erp_id: '4', monto: 25, forma: 'Tarjeta', fecha: '2026-12-18' },
        { erp_id: null, monto: 25, forma: 'Efectivo', fecha: '2026-12-18' },
        { erp_id: '6', monto: 25.001, forma: 'Efectivo', fecha: '2026-12-18' },
    ];
    it('mismo monto, misma forma y del día de la corrección o después', () => {
        expect(candidatosDeReposicion(origen, pendiente).map((a) => a.erp_id)).toEqual(['1', '6']);
    });
    it('no ofrece los ya anotados como otro cobro del portal (salvo anulados)', () => {
        const delPortal = [{ erp_abono_id: '1' }, { erp_abono_id: '6', anulado_at: '2026-12-17' }, { erp_abono_id: null }];
        expect(candidatosDeReposicion(origen, pendiente, delPortal).map((a) => a.erp_id)).toEqual(['6']);
    });
    it('no ofrece los que ya estaban antes del borrado', () => {
        expect(candidatosDeReposicion(origen, { ...pendiente, ids_tras_borrar: ['1'] }).map((a) => a.erp_id)).toEqual(['6']);
    });
    it('sin historial o sin pendiente, nada', () => {
        expect(candidatosDeReposicion(null, pendiente)).toEqual([]);
        expect(candidatosDeReposicion(origen, null)).toEqual([]);
    });
});

describe('avisoDeReposicion', () => {
    const viejo = '2026-12-17T10:00:00Z';
    const ahora = Date.parse('2026-12-17T10:10:00Z');
    it('en los primeros 30 min no se cierra, aunque ya parezca dudoso', () => {
        const a = avisoDeReposicion({ created_at: viejo, ultimo_error: 'Hay más de un abono en la caja que podría ser el corregido.' }, true, ahora);
        expect(a.cerrable).toBe(false);
    });
    it('pasados 30 min sin aviso: revisar y cerrar', () => {
        const a = avisoDeReposicion({ created_at: viejo }, true, Date.parse('2026-12-17T10:31:00Z'));
        expect(a.cerrable).toBe(true);
        expect(a.texto).toMatch(/revisa en la caja/);
    });
    it('si ya puede estar en la caja, no dice «abónalo»', () => {
        for (const e of ['Hay un abono en la caja que podría ser el corregido, pero sin documento…', 'Hay más de un abono en la caja que podría ser el corregido. …']) {
            const a = avisoDeReposicion({ ultimo_error: e, avisado_at: '2026-12-17' }, true);
            expect(a.cerrable).toBe(true);
            expect(a.texto).toMatch(/revisa si ya entró/);
            expect(a.texto).not.toMatch(/Hay que abonarlo/);
        }
    });
    it('avisado: abonar a mano y cerrar aquí', () => {
        expect(avisoDeReposicion({ avisado_at: 'x' }, true).texto).toMatch(/cerrarlo aquí/);
        expect(avisoDeReposicion({ avisado_at: 'x' }, false).texto).toMatch(/quien aprueba/);
    });
    it('mientras reintenta, no se cierra', () => {
        expect(avisoDeReposicion({ created_at: viejo }, true, ahora)).toEqual({ texto: 'El portal lo reintenta solo. No lo abones a mano.', cerrable: false });
    });
});

describe('dos abonos iguales el mismo día', () => {
    it('cada uno conserva su documento, su saldo y sus productos', () => {
        const caja = [
            { erp_id: '3682', monto: 2.1, forma: 'Recibo', documento: 'R-000223', fecha: '2026-12-26' },
            { erp_id: '3681', monto: 2.1, forma: 'Recibo', documento: 'R-000221', fecha: '2026-12-26' },
        ];
        const portal = [
            { id: 1, erp_abono_id: '3681', monto: 2.1, created_at: '2026-12-26T14:09:05Z', saldo_despues: 5.2, detalle: '3 A' },
            { id: 2, erp_abono_id: '3682', monto: 2.1, created_at: '2026-12-26T14:09:06Z', saldo_despues: 3.1, detalle: '1 B' },
        ];
        expect(abonosDelCredito(caja, portal).map((a) => [a.documento, a.saldo_despues, a.detalle]))
            .toEqual([['R-000223', 3.1, '1 B'], ['R-000221', 5.2, '3 A']]);
    });
    it('sólo el pago de una reserva dice su código', () => {
        expect(reservaDelAbono({ forma: 'Recibo', documento: 'P-AZ89RK' })).toBe('P-AZ89RK');
        expect(reservaDelAbono({ forma: 'Tarjeta', documento: 'R-1' })).toBeNull();
        expect(reservaDelAbono({ forma: 'Recibo', documento: '4471' })).toBeNull();
    });
});
