// El día de la caja sale de la apertura VIVA, no de «la última sin cerrar».
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../supabase/functions/_shared/security.ts', () => ({ secretoDeCircuito: () => 'x' }));
const { cajaSinResponder } = await import('../../supabase/functions/_shared/cajaSinResponder.ts');
const { diaDeCaja, fechaDelPanel } = await import('../../supabase/functions/_shared/diaDeCaja.ts');

// `filas`: número de apertura → día. `abierta`: la última sin cerrar del espejo.
function base(filas, abierta) {
    return { filas, from: () => {
        let aper = null;
        const q = {
            select: () => q, is: () => q, order: () => q,
            eq: (c, v) => { if (c === 'erp_apertura_id') aper = v; return q; },
            limit: async () => ({ data: abierta ? [{ abierta_el: abierta }] : [], error: null }),
            maybeSingle: async () => ({ data: filas[aper] ? { abierta_el: filas[aper] } : null, error: null }),
        };
        return q;
    } };
}

describe('diaDeCaja', () => {
    it('lee la fecha del panel', () => {
        expect(fechaDelPanel('21-12-2026')).toBe('2026-12-21');
        expect(fechaDelPanel('')).toBeNull();
    });
    it('de mañana, con el espejo atrasado y la caja contestando, el día es el de hoy', async () => {
        const capturar = vi.fn();
        expect(await diaDeCaja(base({}, '2026-12-20'), 1, { aper: '9', abiertaEl: '2026-12-21' }, capturar)).toBe('2026-12-21');
        expect(capturar).not.toHaveBeenCalled();
    });
    it('sin fecha en el panel, usa la fila de ESA apertura', async () => {
        expect(await diaDeCaja(base({ 9: '2026-12-21' }, '2026-12-20'), 1, { aper: '9' }, vi.fn())).toBe('2026-12-21');
    });
    it('si el espejo no la tiene, la captura', async () => {
        const db = base({}, '2026-12-20');
        expect(await diaDeCaja(db, 1, { aper: '9' }, async () => { db.filas[9] = '2026-12-21'; return true; })).toBe('2026-12-21');
    });
    it('si no se puede saber, lanza: nunca cae a la de ayer', async () => {
        await expect(diaDeCaja(base({}, '2026-12-20'), 1, { aper: '9' }, async () => false)).rejects.toThrow(/de qué día/);
    });
    it('sin caja abierta contesta como antes', async () => {
        expect(await diaDeCaja(base({}, '2026-12-20'), 1, { aper: null }, vi.fn())).toBe('2026-12-20');
    });
});

describe('cajaSinResponder — la caja no contesta', () => {
    const hoy = '2026-12-21';
    const con = (x) => cajaSinResponder({ fila: null, errFila: false, apertura: null, errApertura: false, hoy, avisoEnEspera: 'AVISO', ...x });
    const ayer = { erp_apertura_id: 8, abierta_el: '2026-12-20' };

    it('con la apertura de hoy en el espejo, espera', () => {
        expect(con({ apertura: { erp_apertura_id: 9, abierta_el: hoy } })).toEqual({ que: 'esperar', aper: '9', dia: hoy });
    });
    it.each([['sólo la de ayer', { apertura: ayer }], ['ninguna', {}], ['el espejo ilegible', { errApertura: true }],
        ['una fila anulada con esa clave', { apertura: ayer, fila: { id: 5, anulado_at: 'x' } }]])('con %s: no se anotó nada, seguro, y reintenta la persona', (_n, x) => {
        const r = con(x);
        expect(r).toMatchObject({ que: 'contestar', status: 503,
            cuerpo: { ok: false, codigo: 'caja_no_contesta', no_salio: true, reintenta: 'persona' } });
        expect(r.cuerpo).not.toHaveProperty('movimiento_del_portal');
        expect(r.cuerpo.error).not.toMatch(/ERP|servidor|error/i);
    });
    it('si la clave ya está anotada, nunca dice que no salió', () => {
        const espera = con({ apertura: ayer, fila: { id: 5 } }).cuerpo;
        expect(espera).toMatchObject({ ok: true, repetido: true, en_espera: true, movimiento_del_portal: 5 });
        const lista = con({ apertura: ayer, fila: { id: 5, erp_movimiento_id: 77 } }).cuerpo;
        expect(lista).toMatchObject({ ok: true, repetido: true, movimiento_en_caja: 77 });
        expect(lista).not.toHaveProperty('en_espera');
    });
    it('si no se pudo buscar la clave, queda sin confirmar', () => {
        const c = con({ apertura: ayer, errFila: true }).cuerpo;
        expect(c.sin_confirmar).toBe(true);
        expect(c).not.toHaveProperty('no_salio');
    });
});
