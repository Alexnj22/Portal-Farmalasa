import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc: (...a) => rpc(...a), from: vi.fn() } }));
const { conMemoria, anotarConCola, colaDeInventarioInicial, enviarColaDeInventarioInicial, marcarProductosCreados } = await import('@nucleo/data/inventarioInicialCola');

// Como lo dice Android sin señal.
const SIN_RED = { data: null, error: { message: 'Error: fetch failed: java.net.UnknownHostException: Unable to resolve host', code: '' } };
const linea = { clave: 'k1', productId: 7, cantidad: 3, costo: 2, reemplaza: 55 };
const llamadas = (n) => rpc.mock.calls.filter(([f]) => f === n).length;

describe('la cola del inventario inicial', () => {
    beforeEach(() => { localStorage.clear(); rpc.mockReset(); });

    it('sin señal se queda en el teléfono y al volver sale con su costo y lo que reemplaza', async () => {
        rpc.mockResolvedValue(SIN_RED);
        expect(await anotarConCola(1, linea)).toEqual({ sinSenal: true });
        expect(colaDeInventarioInicial(1)).toHaveLength(1);
        rpc.mockReset(); rpc.mockResolvedValue({ data: 9, error: null });
        expect((await enviarColaDeInventarioInicial()).enviadas).toBe(1);
        expect([llamadas('inventario_inicial_anotar'), llamadas('inventario_inicial_anular'), llamadas('inventario_inicial_poner_costos')]).toEqual([1, 1, 1]);
        expect(colaDeInventarioInicial(1)).toHaveLength(0);
    });

    it('si se corta después de contar, se reintenta con la misma clave', async () => {
        rpc.mockImplementation(async (f) => (f === 'inventario_inicial_anular' ? SIN_RED : { data: 9, error: null }));
        expect(await anotarConCola(1, linea)).toEqual({ sinSenal: true });
        rpc.mockImplementation(async (f) => (f === 'inventario_inicial_anular'
            ? { data: null, error: { code: 'P0001', message: 'LINEA_NO_SE_PUEDE_ANULAR' } } : { data: 9, error: null }));
        expect((await enviarColaDeInventarioInicial()).enviadas).toBe(1);
        expect(new Set(rpc.mock.calls.filter(([f]) => f === 'inventario_inicial_anotar').map(([, p]) => p.p_clave))).toEqual(new Set(['k1']));
        expect(colaDeInventarioInicial(1)).toHaveLength(0);
    });

    it('lo que la base rechaza no se queda en la cola', async () => {
        rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'INVENTARIO_CERRADO' } });
        expect((await anotarConCola(1, linea)).error).toMatch(/ya se cerró/);
        expect(colaDeInventarioInicial(1)).toHaveLength(0);
    });

    it('sin señal recuerda lo último; otro error no', async () => {
        await conMemoria('lista:1', 'inventarios', { inventarios: [{ id: 1 }], error: null });
        expect(await conMemoria('lista:1', 'inventarios', { inventarios: [], error: 'Sin señal', deRed: true })).toMatchObject({ inventarios: [{ id: 1 }], error: null });
        expect(await conMemoria('lista:1', 'inventarios', new Promise(() => {}), 20)).toMatchObject({ inventarios: [{ id: 1 }], error: null });
        expect((await conMemoria('lista:1', 'inventarios', { inventarios: [], error: 'x', deRed: false })).error).toBe('x');
    });

    it('un producto creado sin señal queda por marcar y entra después, una vez', async () => {
        rpc.mockResolvedValue(SIN_RED);
        await marcarProductosCreados(1, 77);
        rpc.mockReset(); rpc.mockResolvedValue({ data: null, error: null });
        await marcarProductosCreados();
        await marcarProductosCreados();
        expect(rpc.mock.calls).toEqual([['inventario_inicial_producto_creado', { p_id: 1, p_product_id: 77 }]]);
    });

    it('una petición colgada no deja la cola tomada', async () => {
        rpc.mockResolvedValue(SIN_RED);
        await anotarConCola(1, linea);
        vi.useFakeTimers();
        try {
            rpc.mockImplementation(() => new Promise(() => {}));
            const primera = enviarColaDeInventarioInicial();
            await vi.advanceTimersByTimeAsync(21000);
            expect(await primera).toMatchObject({ enviadas: 0, sinSenal: true });
            rpc.mockReset(); rpc.mockResolvedValue({ data: 9, error: null });
            expect((await enviarColaDeInventarioInicial()).enviadas).toBe(1);
        } finally { vi.useRealTimers(); }
    });

    it('buscar sin respuesta termina como «sin señal»', async () => {
        const { buscarParaInventarioInicial } = await import('@nucleo/data/inventarioInicial');
        vi.useFakeTimers();
        try {
            rpc.mockImplementation(() => new Promise(() => {}));
            const r = buscarParaInventarioInicial('7702136365352');
            await vi.advanceTimersByTimeAsync(7100);
            expect(await r).toMatchObject({ deRed: true, porCodigo: [], error: expect.stringMatching(/Sin señal/) });
        } finally { vi.useRealTimers(); }
    });
});
