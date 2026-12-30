import { afterEach, describe, it, expect, vi } from 'vitest';
import { CON_PRODUCTO, SIN_LECTURA, esperaPorTope, existenciaDeLaRespuesta, existenciaDelReporte, frenoDeInicial, leerExistencia, lectorPorTanda, lineasDelReporte, paraComparar, tocaSeguir, VALE_MS, yaCargado } from '../../supabase/functions/_shared/existencia-en-caja.ts';

const rep = (...ps) => ({ inventario: ps.map(([id, ...d]) => ({ id_producto: String(id), detalles: d.map(([cantidad, detalle]) => ({ cantidad, detalle })) })) });

describe('lo que hay en la ubicación', () => {
    it('una lista vacía y los productos en 0 son cero', () => {
        expect(existenciaDelReporte({ inventario: [] }).size).toBe(0);
        expect(existenciaDelReporte(rep([5, ['0', '1x1'], ['0', '1x30']])).size).toBe(0);
    });
    it('suma en unidades, y un negativo no se cancela', () => {
        expect(existenciaDelReporte(rep([5, ['2', '1x30'], ['3', '1x1']])).get(5)).toBe(63);
        expect(existenciaDelReporte(rep([5, ['4', '1x1'], ['-4', '1x1']])).get(5)).toBe(8);
    });
    it('lo que no se entiende no es cero', () => {
        for (const p of [null, undefined, {}, [], 'login', { inventario: null }, { inventario: {} }, { error: 'x' },
            { inventario: [{ id_producto: '5' }] }, rep([5, ['', '1x1']]), rep([5, ['abc', '1x1']]), rep(['x', ['1', '1x1']])]) {
            expect(existenciaDelReporte(p)).toBeNull();
        }
    });
});

// La forma leída el 2026-12-24 sin productos.
const VACIA = { sucursal: { dato: 'ZZ-PRIVADO' }, fecha_operacion: '2026-12-24', hora_operacion: '09:22:00', inventario: [] };

describe('la respuesta de la caja', () => {
    it('para comparar viaja por producto', () => expect(paraComparar(new Map([[5, 7], [9, 2]]))).toEqual({ 5: 7, 9: 2 }));
    afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
    it('vacía es cero; con otro status, sin la lista o ilegible, no', () => {
        expect(existenciaDeLaRespuesta(200, JSON.stringify(VACIA)).size).toBe(0);
        const { inventario: _, ...sinLista } = VACIA;
        for (const [st, c] of [[500, JSON.stringify(VACIA)], [302, JSON.stringify(VACIA)], [200, JSON.stringify(sinLista)],
            [200, JSON.stringify({ ...VACIA, inventario: null })], [200, '<html>'], [200, '']]) {
            expect(existenciaDeLaRespuesta(st, c)).toBeNull();
        }
    });
    it('si falla, el error no lleva nada de la respuesta', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...VACIA, inventario: null }), { status: 200 })));
        const p = leerExistencia('c', 1, 2).catch((e) => e);
        await vi.runAllTimersAsync();
        const e = await p;
        expect(e.message).toBe(SIN_LECTURA);
        expect(String(e.stack) + JSON.stringify(e)).not.toContain('ZZ-PRIVADO');
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});

/** La caja y la marca de la base, de mentira pero con la misma regla. */
function mundo(inicial = {}) {
    const caja = new Map(Object.entries(inicial).map(([k, v]) => [Number(k), v]));
    const m = { caja, empezo: false, cae: false, enteras: 0, hora: 0 };
    m.lector = lectorPorTanda(async () => { m.enteras += 1; if (m.cae) throw new Error('x'); return new Map([...caja].filter(([, n]) => n)); }, () => m.hora);
    m.freno = (id, lineas, reintento = false) => frenoDeInicial({
        producto: `P${id}`, erpProductId: id, lineas,
        empezado: m.empezo,
        reintento,
        leer: m.lector,
        empezar: async (n) => { if (m.empezo) return true; if (n !== 0) return false; m.empezo = true; return true; },
    });
    return m;
}
const falta = (unidades) => [{ unidades }];

describe('el freno del inventario inicial', () => {
    it('en cero, carga', async () => {
        expect(await mundo().freno(1, falta(10))).toEqual({ sigue: true });
    });
    it('con cualquier producto adentro no carga nada, y no marca que empezó', async () => {
        const m = mundo({ 9: 1 });
        expect(await m.freno(1, falta(10))).toEqual({ sigue: false, todo: true, error: CON_PRODUCTO });
        expect(m.empezo).toBe(false);
    });
    it('una lectura por minuto, no una por producto', async () => {
        const m = mundo();
        for (let i = 1; i <= 100; i++) { m.hora = i * 3000; expect(await m.freno(i, falta(2))).toEqual({ sigue: true }); m.caja.set(i, 2); }
        expect(m.enteras).toBe(Math.ceil(300_000 / VALE_MS));
    });
    it('una lectura fallida no se guarda', async () => {
        const m = mundo(); await m.freno(1, falta(1));
        m.hora = VALE_MS; m.cae = true; expect((await m.freno(2, falta(1))).lectura).toBe(true);
        m.cae = false; expect(await m.freno(3, falta(1))).toEqual({ sigue: true });
    });
    it('dos corridas a la vez: la que leyó lo de la otra sigue', async () => {
        const m = mundo();
        const r = await frenoDeInicial({ producto: 'P2', erpProductId: 2, lineas: falta(4), empezado: false,
            leer: async () => new Map([[1, 10]]), empezar: async () => { m.empezo = true; return true; } });
        expect(r).toEqual({ sigue: true });
    });
    it('sin poder leer no carga: al empezar frena todo, a la mitad sólo ese producto', async () => {
        const m = mundo(); m.cae = true;
        expect(await m.freno(1, falta(10))).toEqual({ sigue: false, todo: true, lectura: true, error: SIN_LECTURA });
        m.empezo = true;
        expect(await m.freno(1, falta(10))).toEqual({ sigue: false, todo: false, lectura: true, error: SIN_LECTURA });
    });
    it('cortada a la mitad, lo suyo no es existencia anterior', async () => {
        const m = mundo();
        await m.freno(1, falta(10)); m.caja.set(1, 10); m.hora = VALE_MS;
        expect(await m.freno(2, falta(4))).toEqual({ sigue: true });
        // El mismo producto, con un lote hecho y otro no.
        expect(await m.freno(1, [{ unidades: 10, hecho: true, movido: 10 }, { unidades: 5 }])).toEqual({ sigue: true });
    });
    it('una carga que entró sin quedar anotada no se repite', async () => {
        const m = mundo();
        await m.freno(1, falta(10)); m.caja.set(1, 10);
        const r = await m.freno(1, falta(10), true);
        expect(r).toMatchObject({ sigue: false, todo: false });
        expect(r.error).toContain('10 unidades de P1');
    });
    it('un traslado que entra a la mitad frena sólo su producto', async () => {
        const m = mundo();
        await m.freno(1, falta(10)); m.caja.set(1, 10); m.caja.set(2, 3); m.hora = VALE_MS;
        expect((await m.freno(2, falta(4)))).toMatchObject({ sigue: false, todo: false });
        expect(await m.freno(3, falta(4))).toEqual({ sigue: true });
    });
    it('una venta después de cargar no frena', async () => {
        const m = mundo();
        await m.freno(1, falta(10)); m.caja.set(1, 7); m.hora = VALE_MS;
        expect(await m.freno(1, [{ unidades: 10, hecho: true, movido: 10 }, { unidades: 5 }])).toEqual({ sigue: true });
        expect(yaCargado([{ unidades: 10, hecho: true }, { unidades: 5 }])).toBe(10);
    });
});

describe('el primero, releído para seguir solo', () => {
    const d = (lote, cantidad, detalle, fecha_vencimiento) => ({ lote, cantidad, detalle, fecha_vencimiento });
    const caja = { inventario: [{ id_producto: '5', detalles: [d(' AB1 ', '2', '1x30', '2027-08-31'), d('AB1', '0', '1x1', '2027-08-31'), d('', '3', '1x1', '0000-00-00')] }, { id_producto: '9', detalles: [d('Z', '1', '1x1', null)] }] };
    it('trae lote, vencimiento y unidades sólo de ese producto', () => {
        expect(lineasDelReporte(caja, 5)).toEqual([{ lote: 'AB1', vence: '2027-08-31', unidades: 60 }, { lote: '', vence: null, unidades: 3 }]);
    });
    it('no salir en un reporte entero es nada; un reporte que no se entiende no se sabe', () => {
        expect(lineasDelReporte(caja, 77)).toEqual([]);
        for (const p of [null, 'login', { inventario: null }, { inventario: [{ id_producto: '5' }] }]) expect(lineasDelReporte(p, 5)).toBeNull();
    });
    it('un negativo conserva su signo: no puede parecer que cuadra', () => {
        expect(lineasDelReporte({ inventario: [{ id_producto: 5, detalles: [d('A', '-4', '1x1', null)] }] }, 5)[0].unidades).toBe(-4);
    });
    it('sólo sigue la carga que empezó sola, sin confirmar, y con su primer producto', () => {
        const z = { automatico: true, confirmado_at: null, primero_id: 'm1' };
        expect(tocaSeguir(z, 'm1')).toBe(true);
        expect([tocaSeguir(z, 'm2'), tocaSeguir({ ...z, automatico: false }, 'm1'), tocaSeguir({ ...z, confirmado_at: 'x' }, 'm1'), tocaSeguir(null, 'm1')]).toEqual([false, false, false, false]);
    });
});

describe('esperaPorTope: la pasada no pierde su minuto por un instante', () => {
    const ahora = Date.parse('2026-12-29T22:18:43.400Z');
    const hace = (ms) => new Date(ahora - ms).toISOString();
    it('si falta poco para que se libere un lugar, espera eso', () => {
        expect(esperaPorTope(hace(59_500), ahora)).toBe(550);
        expect(esperaPorTope(hace(55_000), ahora)).toBe(5_050);
    });
    it('si falta mucho, ya se liberó o no hay tope lleno, no espera', () => {
        expect(esperaPorTope(hace(20_000), ahora)).toBe(0);
        expect(esperaPorTope(hace(60_000), ahora)).toBe(0);
        expect(esperaPorTope(hace(90_000), ahora)).toBe(0);
        expect(esperaPorTope(null, ahora)).toBe(0);
        expect(esperaPorTope('no es fecha', ahora)).toBe(0);
    });
});
