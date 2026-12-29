// «Volver a enviar» dos veces: la que la caja no confirmó se busca antes de crear otra.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { CajaSinConfirmar } from '../../supabase/functions/_shared/preventaCaja.ts';
import { buscarElReenvio, reenviarAnotando } from '../../supabase/functions/_shared/reenvioSinConfirmar.ts';

const HACE = (ms) => new Date(Date.now() - ms).toISOString();
const VENTA = { vendedor: '123', cliente: { id: '-1', generico: true }, documento: 'consumidor_final', renglones: [{ producto_id: 5, cantidad: 2, factor: 1 }] };
const ENVIADOS = [{ id: '5', cantidad: '2', unidades: '1', id_lote: 0 }];
const BUSQUEDA = { total: 4, vendedor: '123', productos: [5], antes: ['10'], enviados: ENVIADOS };
const marca = (mas = {}) => ({ at: HACE(600_000), venta: VENTA, ...BUSQUEDA, ...mas });

/** Una preventa (`fila.destino`) y lo que hay en la caja: { id: cantidad }. */
function armar({ destino = null, enCaja = {}, ligadas = {}, cajaCae = false, baseCae = false } = {}) {
    const fila = { destino };
    const admin = { from: () => {
        let cambio = null; let en = [];
        const q = {
            select: () => q, update: (c) => { cambio = c; return q; }, in: (_k, v) => { en = v; return q; },
            eq: () => q,
            limit: async () => ({ data: en.filter((x) => ligadas[x]).map((x) => ({ id: ligadas[x], externo_id: x })), error: null }),
            then: (ok, no) => Promise.resolve().then(() => {
                if (baseCae) return { error: { message: 'corte' } };
                Object.assign(fila, cambio); return { error: null };
            }).then(ok, no),
        };
        return q;
    } };
    const http = {
        async get() { return '<input id="fecha" value="2026-12-29">'; },
        async post(_p, d) {
            if (cajaCae) throw new Error('timeout');
            if (d.process === 'get_referencias') return JSON.stringify({ success: true, options: Object.keys(enCaja).map((i) => `<option value='${i}'>R${i}|X|$4</option>`).join('') });
            return JSON.stringify({ id_factura: d.n_ref, codvende: '123', tipo_documento: 'COF', select_cliente: '<option value="-1" selected>X</option>',
                lista: `<tr><td>5</td><input id="cant" value="${enCaja[d.n_ref]}"><input id="unidades" value="1"><input id="precio_venta" value="2"></tr>` });
        },
    };
    return { fila, admin,
        buscar: () => buscarElReenvio(admin, http, { id: 7, branchId: 28, destino: fila.destino }),
        enviar: (f) => reenviarAnotando(admin, { id: 7, destino: fila.destino, venta: VENTA }, f) };
}
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe('buscarElReenvio', () => {
    it('sin un reenvío pendiente, se puede crear', async () => {
        expect(await armar().buscar()).toEqual({ id: null });
    });
    it('sí había llegado: devuelve su número, para corregirla y no repetirla', async () => {
        expect(await armar({ destino: { reenvio: marca() }, enCaja: { 10: 2, 900: 2 } }).buscar()).toEqual({ id: '900' });
    });
    it('la caja la aceptó sin dar el número: se busca por su referencia', async () => {
        const c = armar({ destino: { reenvio: marca({ antes: null, referencia: 'R900' }) }, enCaja: { 899: 2, 900: 2 } });
        expect(await c.buscar()).toEqual({ id: '900' });
    });
    it('la que ya es de otra preventa no es ésta', async () => {
        const c = armar({ destino: { reenvio: marca() }, enCaja: { 900: 2 }, ligadas: { 900: 8 } });
        expect((await c.buscar()).motivo).toMatch(/No está entre las preventas/);
    });
    it('dos parecidas, o una con otra cantidad: no se adivina', async () => {
        expect((await armar({ destino: { reenvio: marca() }, enCaja: { 900: 2, 901: 2 } }).buscar()).motivo).toMatch(/más de una venta parecida/);
        expect((await armar({ destino: { reenvio: marca() }, enCaja: { 900: 1 } }).buscar()).motivo).toMatch(/más de una venta parecida/);
    });
    it('recién enviada, la caja todavía puede estar guardándola', async () => {
        const c = armar({ destino: { reenvio: marca({ at: HACE(30_000) }) } });
        expect((await c.buscar()).motivo).toMatch(/Espera un minuto/);
        expect(c.fila.destino.reenvio.avisada).toBeUndefined();
    });
    it('no aparece: se dice una vez, y sólo sale otra tras el tiempo de leerlo', async () => {
        const c = armar({ destino: { reenvio: marca(), avisos: ['x'] } });
        expect((await c.buscar()).motivo).toMatch(/Si ya se cobró ahí/);
        expect(c.fila.destino.avisos).toEqual(['x']);
        expect((await c.buscar()).motivo).toMatch(/Si ya se cobró ahí/);
        c.fila.destino.reenvio.avisada = HACE(20_000);
        expect(await c.buscar()).toEqual({ id: null });
    });
    it.each([
        ['se cortó a la mitad', { at: HACE(600_000), venta: VENTA }],
        ['no se leyó la lista antes de mandarla', marca({ antes: null })],
    ])('no se buscó (%s): no dice que no está', async (_, reenvio) => {
        const c = armar({ destino: { reenvio }, enCaja: { 900: 2 } });
        const { motivo } = await c.buscar();
        expect(motivo).toMatch(/No se pudo revisar/);
        expect(motivo).not.toMatch(/No está/);
        expect((await c.buscar()).motivo).toBe(motivo);
    });
    it('avisada, pero apareció después: se corrige ésa', async () => {
        expect(await armar({ destino: { reenvio: marca({ avisada: HACE(60_000) }) }, enCaja: { 900: 2 } }).buscar()).toEqual({ id: '900' });
    });
    it('no se pudo leer la caja o guardar el aviso: se frena', async () => {
        expect((await armar({ destino: { reenvio: marca({ avisada: HACE(60_000) }) }, cajaCae: true }).buscar()).motivo).toMatch(/no se sabe/);
        expect((await armar({ destino: { reenvio: marca() }, baseCae: true }).buscar()).motivo).toMatch(/no se sabe/);
    });
});

describe('reenviarAnotando', () => {
    const BIEN = { externo_id: '900', referencia: 'R900', total_caja: 4, renglones_caja: ENVIADOS };
    it('queda anotada antes de mandarla: si se corta a la mitad, se sabe', async () => {
        const c = armar({ destino: { avisos: [] } });
        let alMandar;
        const r = await c.enviar(async () => { alMandar = structuredClone(c.fila.destino); return BIEN; });
        expect(alMandar).toMatchObject({ avisos: [], reenvio: { venta: VENTA } });
        expect(r).toEqual({ resultado: BIEN, marca: null });
    });
    it('si no se puede anotar, no se manda', async () => {
        const mandar = vi.fn();
        await expect(armar({ baseCae: true }).enviar(mandar)).rejects.toThrow(/No se pudo enviar/);
        expect(mandar).not.toHaveBeenCalled();
    });
    it('la caja no contestó y sí la guardó: el toque siguiente la encuentra', async () => {
        const c = armar({ enCaja: { 10: 2, 900: 2 } });
        await expect(c.enviar(async () => { throw new CajaSinConfirmar('La caja no contestó.', BUSQUEDA); })).rejects.toThrow(/no contestó/);
        expect(await c.buscar()).toEqual({ id: '900' });
    });
    it('aceptada sin número: vuelve con qué buscarla', async () => {
        const c = armar({ enCaja: { 899: 2, 900: 2 } });
        const { marca: m } = await c.enviar(async () => ({ ...BIEN, externo_id: null }));
        c.fila.destino = { reenvio: m };
        expect(await c.buscar()).toEqual({ id: '900' });
    });
    it('la caja dijo que no: no queda nada pendiente', async () => {
        const c = armar({ destino: { avisos: [] } });
        await expect(c.enviar(async () => { throw new Error('La caja no aceptó la preventa.'); })).rejects.toThrow();
        expect(c.fila.destino).toEqual({ avisos: [] });
    });
});

it('preventa-caja: busca el reenvío anterior después de la factura y antes de crear, y guarda la marca', () => {
    const f = readFileSync('supabase/functions/preventa-caja/index.ts', 'utf8');
    const orden = ['rpc("preventa_directa_preparar"', 'await sePuedeReenviar(', 'const { data: tomada, error: eTomada }', 'if (eTomada || !tomada) return', 'await buscarElReenvio(', 'idEnLaCaja = anterior.id;', 'await reenviarAnotando('].map((t) => f.indexOf(t));
    expect(orden[0]).toBeGreaterThan(0);
    expect([...orden].sort((a, b) => a - b)).toEqual(orden);
    expect(f).toContain('...(reenvio ? { reenvio } : {})');
});
