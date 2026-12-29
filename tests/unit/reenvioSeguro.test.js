// «Volver a enviar»: sin saber si la cobraron, no se arma otra venta.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../../supabase/functions/_shared/security.ts', () => ({ secretoDeCircuito: () => 'x' }));
const { leerFacturas, NO_SE_SABE_SI_LA_COBRARON, sePuedeReenviar } = await import('../../supabase/functions/_shared/reenvioSeguro.ts');

/** Las facturas que ya están en el portal, por número de la caja y sucursal. */
function portal(facturas = [], falla = null) {
    const db = { facturas, vueltas: 0, from: () => {
        const f = {};
        const q = {
            select: () => q, eq: (c, v) => { f[c] = v; return q; },
            limit: async () => {
                db.vueltas += 1;
                if (falla === db.vueltas) return { data: null, error: { message: 'corte' } };
                return { data: db.facturas.filter((x) => x.erp_invoice_id === f.erp_invoice_id && x.branch_id === f.branch_id), error: null };
            },
        };
        return q;
    } };
    return db;
}
const FACTURA = { erp_invoice_id: '440001', branch_id: 27 };
const PEDIDO = { branchId: 27, externoId: '440001', fechas: ['2026-12-25T15:00:00Z', '2026-12-25T16:00:00Z'] };
const FRENADA = { puede: false, motivo: NO_SE_SABE_SI_LA_COBRARON };

describe('sePuedeReenviar', () => {
    it('la factura que llega tarde: la lectura la trae y no se crea otra', async () => {
        const db = portal();
        const r = await sePuedeReenviar(db, PEDIDO, async () => { db.facturas.push(FACTURA); return true; });
        expect(r.puede).toBe(false);
        expect(r.motivo).toMatch(/ya se facturó/);
    });
    it('borrada de verdad: lectura buena y sin factura, sí se reenvía', async () => {
        expect(await sePuedeReenviar(portal(), PEDIDO, async () => true)).toEqual({ puede: true });
    });
    it('la lectura falla o se cae: se frena', async () => {
        expect(await sePuedeReenviar(portal(), PEDIDO, async () => false)).toEqual(FRENADA);
        expect(await sePuedeReenviar(portal(), PEDIDO, async () => { throw new Error('red'); })).toEqual(FRENADA);
    });
    it('una lectura que ya venía corriendo no cuenta: se pide y se espera otra', async () => {
        const db = portal();
        const pasos = [];
        // La de cada minuto termina bien, pero leyó la caja antes del cobro.
        pasos.push('termina la de antes, sin la factura');
        const r = await sePuedeReenviar(db, PEDIDO, async () => {
            pasos.push('empieza la nueva');
            await new Promise((ok) => setTimeout(ok, 5));
            db.facturas.push(FACTURA);
            pasos.push('termina la nueva');
            return true;
        });
        expect(pasos).toEqual(['termina la de antes, sin la factura', 'empieza la nueva', 'termina la nueva']);
        expect(db.vueltas).toBe(2);
        expect(r.puede).toBe(false);
    });
    it('si no se puede buscar la factura, antes o después de leer, se frena', async () => {
        const leer = vi.fn(async () => true);
        expect(await sePuedeReenviar(portal([], 1), PEDIDO, leer)).toEqual(FRENADA);
        expect(leer).not.toHaveBeenCalled();
        expect(await sePuedeReenviar(portal([], 2), PEDIDO, leer)).toEqual(FRENADA);
    });
    it('ya facturada: ni siquiera pide la lectura', async () => {
        const leer = vi.fn(async () => true);
        expect((await sePuedeReenviar(portal([FACTURA]), PEDIDO, leer)).motivo).toMatch(/ya se facturó/);
        expect(leer).not.toHaveBeenCalled();
    });
    it('corregida días después: lee desde que se creó, no desde la corrección', async () => {
        const leer = vi.fn(async () => true);
        await sePuedeReenviar(portal(), { ...PEDIDO, fechas: ['2026-12-21T16:00:00Z', '2026-12-25T16:00:00Z'] }, leer);
        expect(leer.mock.calls[0][0].fini).toBe('2026-12-20');
    });
    it('lee desde el día antes de crearla, en hora de El Salvador; sin fecha se frena', async () => {
        const leer = vi.fn(async () => true);
        // 2 a. m. UTC del 26 es la noche del 25 aquí.
        await sePuedeReenviar(portal(), { ...PEDIDO, fechas: ['2026-12-26T02:00:00Z', null] }, leer);
        expect(leer.mock.calls[0][0]).toMatchObject({ branchId: 27, fini: '2026-12-24' });
        leer.mockClear();
        expect(await sePuedeReenviar(portal(), { ...PEDIDO, fechas: [null, null] }, leer)).toEqual(FRENADA);
        expect(leer).not.toHaveBeenCalled();
    });
});

describe('leerFacturas', () => {
    const contesta = (cuerpo, status = 200) => { globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(cuerpo), { status })); };
    const original = globalThis.fetch;
    const LECTURA = { branchId: 27, fini: '2026-12-24', ffin: '2026-12-25' };
    beforeEach(() => { vi.stubGlobal('Deno', { env: { get: () => 'http://base' } }); vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { globalThis.fetch = original; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it('sólo es buena si ESA sucursal se leyó y trajo facturas', async () => {
        contesta({ ok: true, results: [{ branchId: 27, total: 60 }] });
        expect(await leerFacturas(LECTURA)).toBe(true);
        expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toEqual(LECTURA);
    });
    it.each([
        ['la sucursal falló', { ok: true, results: [{ branchId: 27, error: 'HTTP 500' }] }],
        ['contestó otra sucursal', { ok: true, results: [{ branchId: 28, total: 60 }] }],
        ['no contestó ninguna', { ok: true, results: [] }],
        ['vino vacía', { ok: true, results: [{ branchId: 27, total: 0 }] }],
        ['no trae el detalle', { ok: true }],
    ])('no es buena: %s', async (_, cuerpo) => {
        contesta(cuerpo);
        expect(await leerFacturas(LECTURA)).toBe(false);
    });
    it('un error del servidor o de la red tampoco', async () => {
        contesta({ results: [{ branchId: 27, total: 60 }] }, 500);
        expect(await leerFacturas(LECTURA)).toBe(false);
        globalThis.fetch = vi.fn(async () => { throw new Error('plazo'); });
        expect(await leerFacturas(LECTURA)).toBe(false);
    });
});

it('preventa-caja: primero ve que no está en la caja, luego pregunta, y sólo entonces suelta el número', () => {
    const f = readFileSync('supabase/functions/preventa-caja/index.ts', 'utf8');
    const [ve, pregunta, frena, suelta] = ['await preventaVivaEnLaCaja(http, idEnLaCaja', 'await sePuedeReenviar(', 'if (!re.puede) return await fallar(re.motivo, 409);', 'idEnLaCaja = null;\n']
        .map((t) => f.indexOf(t));
    expect(ve).toBeGreaterThan(0);
    expect(pregunta).toBeGreaterThan(ve);
    expect(frena).toBeGreaterThan(pregunta);
    expect(suelta).toBeGreaterThan(frena);
    expect(f.split('idEnLaCaja = null;\n')).toHaveLength(2);
});
