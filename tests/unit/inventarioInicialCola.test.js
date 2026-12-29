import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc: (...a) => rpc(...a), from: vi.fn() } }));
const { conMemoria, anotarConCola, anotarVariasConCola, colaDeInventarioInicial, enviarColaDeInventarioInicial, marcarProductosCreados } = await import('@nucleo/data/inventarioInicialCola');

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

    it('un tropiezo del servidor es como no tener señal: se queda, sale solo y no se cuenta dos veces', async () => {
        for (const error of [{ message: '<html><head><title>502 Bad Gateway</title></head></html>' }, { message: '' },
            { message: 'upstream connect error or disconnect' }, { code: '57P03', message: 'the database system is starting up' }, { code: 'PGRST002', message: 'schema cache' }]) {
            localStorage.clear(); rpc.mockReset(); rpc.mockResolvedValue({ data: null, error });
            const r = await anotarVariasConCola(1, [linea]);
            expect([r.sinSenal, r.rechazadas.length, r.guardadas.length]).toEqual([true, 0, 1]);
            expect(colaDeInventarioInicial(1)[0].error).toBeNull();
            rpc.mockResolvedValue({ data: 9, error: null });
            expect((await enviarColaDeInventarioInicial()).enviadas).toBe(1);
            expect(new Set(rpc.mock.calls.filter(([f]) => f === 'inventario_inicial_anotar').map(([, p]) => p.p_clave))).toEqual(new Set(['k1']));
        }
    });

    it('lo que quedó como «No se guardó» por un tropiezo vuelve a salir; una regla, no', async () => {
        localStorage.setItem('inventario_inicial_cola', JSON.stringify([
            { ...linea, inventarioId: 1, error: '<html>503 Service Unavailable</html>' }, { ...linea, clave: 'k2', inventarioId: 1, error: 'Este inventario ya se cerró.' }]));
        rpc.mockResolvedValue({ data: 9, error: null });
        expect((await enviarColaDeInventarioInicial()).enviadas).toBe(1);
        expect(colaDeInventarioInicial(1).map((x) => x.clave)).toEqual(['k2']);
    });

    it('una línea que siempre tropieza no detiene a las demás, y la próxima vez va al final', async () => {
        localStorage.setItem('inventario_inicial_cola', JSON.stringify([{ ...linea, clave: 'mala', inventarioId: 1, error: null }, { ...linea, clave: 'buena', inventarioId: 1, error: null }]));
        rpc.mockImplementation(async (_f, p) => (p.p_clave === 'mala' ? { data: null, error: { code: '55P03', message: 'lock timeout' } } : { data: 9, error: null }));
        expect(await enviarColaDeInventarioInicial()).toMatchObject({ enviadas: 1, sinSenal: true });
        expect(colaDeInventarioInicial(1)).toMatchObject([{ clave: 'mala', error: null, tropiezos: 1 }]);
        localStorage.setItem('inventario_inicial_cola', JSON.stringify([...JSON.parse(localStorage.getItem('inventario_inicial_cola')), { ...linea, clave: 'otra', inventarioId: 1, error: null }]));
        rpc.mockClear(); await enviarColaDeInventarioInicial();
        expect(rpc.mock.calls[0][1].p_clave).toBe('otra');
    });

    it('si el servidor no responde a varias seguidas, para', async () => {
        localStorage.setItem('inventario_inicial_cola', JSON.stringify([1, 2, 3, 4, 5].map((n) => ({ ...linea, clave: `c${n}`, inventarioId: 1, error: null }))));
        rpc.mockReset(); rpc.mockResolvedValue({ data: null, error: { message: '<html>503 Service Unavailable</html>' } });
        await enviarColaDeInventarioInicial();
        expect(rpc).toHaveBeenCalledTimes(3);
        expect(colaDeInventarioInicial(1)).toHaveLength(5);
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

describe('varias presentaciones de un producto', () => {
    beforeEach(() => { localStorage.clear(); rpc.mockReset(); });
    const tres = ['a', 'b', 'c'].map((clave, i) => ({ clave, productId: 7, presentacion: clave, cantidad: i + 1, costo: i ? 0 : 2 }));
    // La base: una clave entra una vez.
    const base = (rechaza = null) => { const dentro = new Set(); rpc.mockImplementation(async (f, p) => {
        if (f !== 'inventario_inicial_anotar') return { data: null, error: null };
        if (p.p_clave === rechaza) return { data: null, error: { code: 'P0001', message: 'CANTIDAD_IMPOSIBLE' } };
        dentro.add(p.p_clave); return { data: dentro.size, error: null };
    }); return dentro; };

    it('sin señal quedan las tres en el teléfono, sin esperar por cada una, y al volver entran una vez', async () => {
        rpc.mockResolvedValue(SIN_RED);
        expect(await anotarVariasConCola(1, tres)).toMatchObject({ sinSenal: true, rechazadas: [], guardadas: tres });
        expect(llamadas('inventario_inicial_anotar')).toBe(1);
        expect(colaDeInventarioInicial(1)).toHaveLength(3);
        const dentro = base();
        expect((await enviarColaDeInventarioInicial()).enviadas).toBe(3);
        expect([...dentro]).toEqual(['a', 'b', 'c']);
        expect(colaDeInventarioInicial(1)).toHaveLength(0);
    });

    it('si rechaza la segunda, entran la primera y la tercera', async () => {
        const dentro = base('b');
        const r = await anotarVariasConCola(1, tres);
        expect(r.guardadas.map((l) => l.clave)).toEqual(['a', 'c']);
        expect(r.rechazadas).toEqual([{ ...tres[1], error: expect.stringMatching(/demasiado grande/) }]);
        expect([...dentro]).toEqual(['a', 'c']);
        expect(colaDeInventarioInicial(1)).toHaveLength(0);
    });

    it('si la respuesta se pierde después de entrar, se reintenta con la misma clave', async () => {
        const dentro = base(); const bien = rpc.getMockImplementation(); let n = 0;
        rpc.mockImplementation(async (f, p) => { const x = await bien(f, p); n += 1; return n === 1 ? SIN_RED : x; });
        expect((await anotarVariasConCola(1, tres)).sinSenal).toBe(true);
        await enviarColaDeInventarioInicial();
        expect([...dentro]).toEqual(['a', 'b', 'c']);
        expect(colaDeInventarioInicial(1)).toHaveLength(0);
    });

    it('si la app se cierra a la mitad, las que faltan ya estaban en el teléfono', async () => {
        rpc.mockImplementation(() => new Promise(() => {}));
        anotarVariasConCola(1, tres);
        expect(colaDeInventarioInicial(1)).toHaveLength(3);
    });

    it('mandar dos veces las mismas claves no deja nada de más', async () => {
        const dentro = base();
        await Promise.all([anotarVariasConCola(1, tres), anotarVariasConCola(1, tres)]);
        expect(dentro.size).toBe(3);
        expect(colaDeInventarioInicial(1)).toHaveLength(0);
    });

    it('dos líneas con la misma clave no se aceptan: la segunda se perdería', async () => {
        await expect(anotarVariasConCola(1, [tres[0], { ...tres[1], clave: 'a' }])).rejects.toThrow(/propia clave/);
        expect(colaDeInventarioInicial(1)).toHaveLength(0);
    });
});
