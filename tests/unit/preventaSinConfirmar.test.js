// La venta que la caja no confirmó: al enviarla otra vez se busca, no se repite.
import { describe, expect, it, vi } from 'vitest';
import { buscarLaSinConfirmar, repetirLaSinConfirmar, revisarLaDeReserva } from '../../supabase/functions/_shared/preventaSinConfirmar.ts';

const responder = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
const HACE = (ms) => new Date(Date.now() - ms).toISOString();
const VENTA = { cliente: { id: '-1', generico: true }, documento: 'consumidor_final', renglones: [{ producto_id: 5, cantidad: 2, factor: 1 }] };
const fila = (mas = {}) => ({ id: 7, branch_id: 28, estado: 'fallida', externo_id: null, externo_ref: null, updated_at: HACE(600_000), created_at: HACE(600_000),
    total: 4, vendedor_codigo: '123', venta: VENTA,
    destino: { sin_confirmar: { total: 4, vendedor: '123', productos: [5], antes: ['10'], enviados: [{ id: '5', cantidad: '2', unidades: '1', id_lote: 0 }] } }, ...mas });

// `enCaja`: { id: cantidad }. `ligadas`: { externo_id: preventa }. `iguales`: otras ventas iguales sin número.
function armar({ p = fila(), enCaja = {}, ligadas = {}, iguales = [], falla = false } = {}) {
    const pedidos = []; const anotado = [];
    const admin = { from: (tabla) => {
        const f = {}; let cambio = null; let en = null;
        const cumple = () => (!f.estado || f.estado.includes(p.estado)) && !(f.soloNuevas && p.destino?.repetida) && !(f.sinNumero && p.externo_id);
        const q = {
            insert: async (x) => { anotado.push(x); return { error: null }; },
            update: (c) => { cambio = c; return q; }, neq: () => q, gte: () => q,
            select: () => q, eq: (k, v) => { f[k] = v; return q; },
            in: (k, v) => { if (k === 'externo_id') en = v; else f[k] = v; return q; },
            is: (k) => { if (k === 'destino->repetida') f.soloNuevas = true; else if (k === 'destino->avisada') f.sinAviso = true; else f.sinNumero = true; return q; },
            limit: async () => ({ error: null, data: tabla === 'erp_sucursal_map' ? [{ erp_sucursal_id: 4 }]
                : tabla === 'app_reservas' ? [{ preventa_id: 7 }] : Array.isArray(f.id) ? [{ ...p }]
                : en ? en.filter((x) => ligadas[x]).map((x) => ({ id: ligadas[x], externo_id: x })) : iguales }),
            maybeSingle: async () => ({ data: { ...p }, error: null }),
            // Como la base: el cambio y su condición, de una vez.
            then: (ok, no) => Promise.resolve().then(() => {
                if (!cambio) return { data: [], error: null };
                if (f.sinAviso && p.destino?.avisada) return { data: [], error: null };
                if (!cumple()) return { data: [], error: null };
                Object.assign(p, cambio);
                return { data: [{ id: p.id }], error: null };
            }).then(ok, no),
        };
        return q;
    } };
    const http = {
        async get() { return '<input id="fecha" value="2026-12-29">'; },
        async post(_p, d) {
            pedidos.push(d.process);
            if (falla) throw new Error('timeout');
            if (d.process === 'get_referencias') return JSON.stringify({ success: true, options: Object.keys(enCaja).map((i) => `<option value='${i}'>R${i}|X|$4</option>`).join('') });
            return JSON.stringify({ id_factura: d.n_ref, codvende: '123', tipo_documento: 'COF', select_cliente: '<option value="-1" selected>X</option>',
                lista: `<tr><td>5</td><input id="cant" value="${enCaja[d.n_ref]}"><input id="unidades" value="1"><input id="precio_venta" value="2"></tr>` });
        },
    };
    const entrar = async () => http;
    return { p, pedidos, anotado,
        pedir: async () => (await buscarLaSinConfirmar(admin, 7, 'ana', responder, entrar)).json(),
        reserva: async (quien = 'ana', noEstan = null) => { const r = await revisarLaDeReserva(admin, [41], quien, responder, entrar, noEstan); return r && r.json(); },
        repetir: async (quien, crear, noEsta = true) => { const r = await repetirLaSinConfirmar(admin, 7, quien, responder, entrar, crear, noEsta); return { ...r, dicho: await r.respuesta.json() }; } };
}

describe('buscarLaSinConfirmar', () => {
    it('está en la caja: se liga y contesta que llegó', async () => {
        const c = armar({ enCaja: { 10: 2, 900: 2 } });
        expect(await c.pedir()).toMatchObject({ ok: true, externo_id: '900', referencia: 'R900' });
        expect(c.p).toMatchObject({ estado: 'viva', externo_id: '900', error: null });
        expect(c.pedidos).not.toContain('insert_preventa');
        expect(c.anotado[0]).toMatchObject({ user_id: 'ana', action: 'PREVENTA_CONFIRMADA', target_id: '7' });
    });
    it('no toma otra venta igual que ya es de otra preventa', async () => {
        expect((await armar({ enCaja: { 900: 2, 901: 2 }, ligadas: { 901: 8 } }).pedir()).externo_id).toBe('900');
    });
    it('más de una parecida: sigue sin saberse', async () => {
        const c = armar({ enCaja: { 900: 2, 901: 2 } });
        expect((await c.pedir()).codigo).toBe('NO_SE_SABE');
        expect(c.p.estado).toBe('fallida');
    });
    it('mismo total y producto pero otra cantidad: no se liga', async () => {
        const c = armar({ enCaja: { 900: 4 } });
        expect((await c.pedir()).codigo).toBe('NO_SE_SABE');
        expect(c.p.externo_id).toBe(null);
    });
    it('otra venta igual sin número: podría ser la suya, no se liga', async () => {
        const c = armar({ enCaja: { 900: 2 }, iguales: [{ id: 8, estado: 'enviando', destino: null }] });
        expect((await c.pedir()).codigo).toBe('NO_SE_SABE');
    });
    it('la que ya se repitió no impide ligar a la nueva', async () => {
        const iguales = [{ id: 6, estado: 'fallida', destino: { sin_confirmar: {}, repetida: { por: 'ana' } } }];
        expect((await armar({ enCaja: { 900: 2 }, iguales }).pedir()).ok).toBe(true);
    });
    it('no está y pasó un rato: lo dice, con cuál es', async () => {
        expect(await armar({ enCaja: { 10: 2 } }).pedir()).toMatchObject({ codigo: 'REVISAR', preventa_id: 7 });
    });
    it('no está pero acaba de mandarse, o la caja no se lee: sigue sin saberse', async () => {
        expect((await armar({ p: fila({ updated_at: HACE(5_000) }) }).pedir()).codigo).toBe('NO_SE_SABE');
        expect((await armar({ falla: true }).pedir()).codigo).toBe('NO_SE_SABE');
    });
    it('no se sabe qué había antes: no dice que no está, pide buscarla', async () => {
        const r = await armar({ p: fila({ destino: { sin_confirmar: { antes: null } } }) }).pedir();
        expect(r).toMatchObject({ codigo: 'REVISAR', sin_buscar: true });
        expect(r.error).toMatch(/No se pudo buscar/);
    });
    it('ya se ligó: contesta con su número sin tocar la caja', async () => {
        const c = armar({ p: fila({ estado: 'viva', externo_id: '900', externo_ref: '77' }) });
        expect(await c.pedir()).toMatchObject({ ok: true, referencia: '77' });
        expect(c.pedidos).toHaveLength(0);
    });
});

describe('repetirLaSinConfirmar', () => {
    const crear = () => vi.fn(async () => responder({ ok: true, preventa: { id: 8 } }));
    it('dos personas a la vez: sale una sola, y queda quién fue', async () => {
        const c = armar(); const hacer = crear();
        const r = await Promise.all([c.repetir('ana', hacer), c.repetir('beto', hacer)]);
        expect(hacer).toHaveBeenCalledTimes(1);
        expect(r.filter((x) => x.creada)).toHaveLength(1);
        expect(r.find((x) => !x.creada).dicho.codigo).toBe('LLEGO');
        expect(['ana', 'beto']).toContain(c.p.destino.repetida.por);
    });
    it('sí había llegado: no manda otra', async () => {
        const hacer = crear();
        expect((await armar({ enCaja: { 900: 2 } }).repetir('ana', hacer)).dicho).toMatchObject({ ok: false, codigo: 'LLEGO' });
        expect(hacer).not.toHaveBeenCalled();
    });
    it('no aparece, o no se pudo buscar: sin que la persona diga que no está, no manda otra', async () => {
        const hacer = crear();
        const sinLista = fila({ destino: { sin_confirmar: { total: 4, vendedor: '123', productos: [5], antes: null } } });
        for (const p of [fila(), sinLista]) {
            const c = armar({ p });
            expect((await c.repetir('ana', hacer, false)).dicho).toMatchObject({ codigo: 'REVISAR', preventa_id: 7, se_puede_repetir: true });
            expect(c.p.destino.repetida).toBeUndefined();
        }
        expect(hacer).not.toHaveBeenCalled();
    });
    it('mientras no se sepa, no manda otra', async () => {
        const hacer = crear();
        expect((await armar({ falla: true }).repetir('ana', hacer)).dicho.codigo).toBe('NO_SE_SABE');
        expect(hacer).not.toHaveBeenCalled();
    });
    it('la nueva falló y se sabe: se puede volver a intentar', async () => {
        const c = armar();
        await c.repetir('ana', async () => responder({ ok: false, codigo: 'FALLO' }, 409));
        expect(c.p.destino.repetida).toBeUndefined();
        expect(c.p.destino.sin_confirmar).toBeTruthy();
    });
});

describe('revisarLaDeReserva', () => {
    it('la anterior sí llegó: contesta con su número y no se manda otra', async () => {
        expect(await armar({ enCaja: { 900: 2 } }).reserva()).toMatchObject({ ok: true, referencia: 'R900' });
    });
    it('no se sabe: no deja enviar, por más que se repita', async () => {
        const c = armar({ falla: true });
        expect((await c.reserva()).codigo).toBe('NO_SE_SABE');
        expect((await c.reserva()).codigo).toBe('NO_SE_SABE');
    });
    const yaLoLeyo = (c) => { c.p.destino.avisada.at = new Date(Date.now() - 20_000).toISOString(); };
    it('no está: primero lo dice; leído, si la envían de nuevo, sale', async () => {
        const c = armar();
        expect((await c.reserva()).codigo).toBe('REVISAR');
        expect(c.p.destino.avisada.por).toBe('ana');
        yaLoLeyo(c);
        expect(await c.reserva()).toBe(null);
    });
    it('la pantalla que pregunta: sólo sale otra con el «sí» para ésa, por más que espere', async () => {
        for (const p of [fila(), fila({ estado: 'enviando', destino: null })]) {
            const c = armar({ p });
            expect(await c.reserva('ana', [])).toMatchObject({ codigo: 'REVISAR', preventa_id: 7, se_puede_repetir: true });
            yaLoLeyo(c);
            expect((await c.reserva('ana', [])).codigo).toBe('REVISAR');
            expect((await c.reserva('ana', [99])).codigo).toBe('REVISAR');
            expect(await c.reserva('ana', [7])).toBe(null);
        }
    });
    it('sin haberlo dicho antes, un «sí» no alcanza', async () => {
        expect((await armar().reserva('ana', [7])).codigo).toBe('REVISAR');
    });
    it('dos seguidas, la red o dos personas: ninguna sale, y queda quién fue el primero', async () => {
        const c = armar();
        expect((await c.reserva('ana')).codigo).toBe('REVISAR');
        expect((await c.reserva('beto')).codigo).toBe('REVISAR');
        expect(c.p.destino.avisada.por).toBe('ana');
        const d = armar();
        const [x, y] = await Promise.all([d.reserva('ana'), d.reserva('beto')]);
        expect([x.codigo, y.codigo]).toEqual(['REVISAR', 'REVISAR']);
    });
    it('se cortó a la mitad: lo dice, la deja como fallida y después se puede enviar', async () => {
        const c = armar({ p: fila({ estado: 'enviando', destino: null }) });
        expect((await c.reserva()).codigo).toBe('REVISAR');
        expect(c.p.estado).toBe('fallida');
        expect((await c.reserva()).codigo).toBe('REVISAR');
        yaLoLeyo(c);
        expect(await c.reserva()).toBe(null);
    });
    it('falló y se sabe, o ya está en caja: sigue como siempre', async () => {
        expect(await armar({ p: fila({ destino: null }) }).reserva()).toBe(null);
        expect(await armar({ p: fila({ estado: 'viva', externo_id: '900' }) }).reserva()).toBe(null);
    });
});
