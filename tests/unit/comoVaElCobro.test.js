// En qué va un cobro ANTES de tocar la caja (2026-12-25, revisión): «No se cobró»
// sólo con la lectura completa y sin rastro de un cobro.
import { describe, expect, it } from 'vitest';
import { comoVaElCobro, facturaDeLaCaja } from '../../supabase/functions/_shared/comoVaElCobro.ts';

const PV = { id: 7, branch_id: 4, estado: 'viva', sistema: 'caja', externo_id: '555', externo_ref: '31', total: 10 };
const falla = { data: null, error: { message: 'corte' } };
/** Una base que contesta por tabla. */
const base = (porTabla) => ({
    from: (tabla) => {
        const r = porTabla[tabla] ?? { data: tabla === 'sales_invoices' ? [] : null, error: null };
        const q = { select: () => q, eq: () => q, limit: async () => r, maybeSingle: async () => r };
        return q;
    },
});
const da = (data) => ({ data, error: null });

describe('comoVaElCobro', () => {
    it('sin cobro y sin factura: no se cobró', async () => {
        expect(await comoVaElCobro(base({ preventas: da(PV) }), 7)).toMatchObject({ codigo: 'NO_SE_COBRO', error: null, fila: null, enLaCaja: null });
    });
    it('ya se cobró y falla al leer la preventa: nunca «no se cobró»', async () => {
        const r = await comoVaElCobro(base({ cobro_kiosco_cobros: da({ estado: 'finalizada' }), preventas: falla }), 7);
        expect(r.codigo).toBe('NO_SE_SABE');
        expect(r.error).toBeTruthy();
    });
    it.each([
        ['el cobro', { cobro_kiosco_cobros: falla, preventas: da(PV) }],
        ['la preventa', { preventas: falla }],
        ['la factura', { preventas: da(PV), sales_invoices: falla }],
    ])('si no se puede leer %s, no se sabe', async (_n, tablas) => {
        const r = await comoVaElCobro(base(tablas), 7);
        expect(r.codigo).toBe('NO_SE_SABE');
        expect(r.error).toBeTruthy();
    });
    it.each([['guardada', 'GUARDADA'], ['cobrando', 'NO_SE_SABE'], ['finalizando', 'NO_SE_SABE'], ['incierta', 'NO_SE_SABE'], ['finalizada', 'NO_SE_SABE']])(
        'con un cobro «%s» el código de salida es %s', async (estado, codigo) => {
            expect((await comoVaElCobro(base({ cobro_kiosco_cobros: da({ estado }), preventas: da(PV) }), 7)).codigo).toBe(codigo);
        });
    it('facturada sin cobro del portal: la cobró la caja', async () => {
        const r = await comoVaElCobro(base({ preventas: da({ ...PV, estado: 'facturada' }) }), 7);
        expect(r.codigo).not.toBe('NO_SE_COBRO');
        expect(r.enLaCaja).toEqual({ ya_cobrada: true, en_la_caja: true, referencia: '31', total: 10, ticket: null, copago: null });
        // Aunque no se pueda leer la factura: la preventa ya lo dice.
        expect((await comoVaElCobro(base({ preventas: da({ ...PV, estado: 'facturada' }), sales_invoices: falla }), 7)).enLaCaja).toBeTruthy();
    });
    it('la factura ya llegó y la preventa sigue «viva»: también es cobrada', async () => {
        const r = await comoVaElCobro(base({ preventas: da(PV), sales_invoices: da([{ id: 1, estado: 'FINALIZADA', total: 9.5 }]) }), 7);
        expect(r.enLaCaja).toMatchObject({ en_la_caja: true, total: 9.5 });
    });
    it.each(['NULA', 'DTE INVALIDADO EN MH'])('una factura «%s» no es un cobro, tampoco con la preventa «facturada»', async (estado) => {
        const sales_invoices = da([{ id: 1, estado, total: 10 }]);
        expect(await facturaDeLaCaja(base({ sales_invoices }), PV)).toEqual({ factura: null, anulada: true, error: null });
        for (const de of ['viva', 'facturada']) {
            expect(await comoVaElCobro(base({ preventas: da({ ...PV, estado: de }), sales_invoices }), 7)).toMatchObject({ codigo: 'NO_SE_COBRO', enLaCaja: null });
        }
    });
    it('una anulada y otra que vale: es cobrada', async () => {
        const sales_invoices = da([{ id: 1, estado: 'NULA', total: 10 }, { id: 2, estado: 'FINALIZADA', total: 8 }]);
        expect((await comoVaElCobro(base({ preventas: da(PV), sales_invoices }), 7)).enLaCaja).toMatchObject({ total: 8 });
    });
});
