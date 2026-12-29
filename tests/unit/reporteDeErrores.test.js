import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn(() => Promise.resolve({ error: null }));
const oyentes = { salida: [], visible: [] };
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc } }));
vi.mock('@plataforma/cicloDeVida', () => ({
    visibilidad: () => 'visible',
    escucharSalida: (f) => oyentes.salida.push(f),
    escucharVisibilidad: (f) => oyentes.visible.push(f),
}));

const RED = 'TypeError: NetworkError when attempting to fetch resource.';
let mensajeAmigable;
let cortes;

beforeEach(async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.resetModules();
    rpc.mockClear();
    oyentes.salida = []; oyentes.visible = [];
    const { instalarReporteDeErrores } = await import('@nucleo/data/reporteDeErrores');
    cortes = await import('@nucleo/utils/guardadosCortados');
    ({ mensajeAmigable } = await import('@nucleo/utils/errorMessages'));
    instalarReporteDeErrores(() => '/inicio', '1');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const seVa = () => oyentes.salida.forEach((f) => f());
const enviados = () => rpc.mock.calls.map((c) => c[1].mensaje);

describe('lo que se corta no siempre es una falla', () => {
    it('la página que se recarga no reporta las lecturas que cortó, ni antes ni después de irse', () => {
        mensajeAmigable(new Error(RED));
        mensajeAmigable(new Error('No se pudieron leer las marcas de asistencia'));
        mensajeAmigable(new Error('AbortError: The operation was aborted.'));
        vi.advanceTimersByTime(700);
        seVa();
        mensajeAmigable(new Error('Failed to fetch dynamically imported module: https://x/a.js'));
        vi.advanceTimersByTime(60_000);
        expect(rpc).not.toHaveBeenCalled();
    });

    it('un corte suelto no se reporta; si se repite, sí', () => {
        mensajeAmigable(new Error(RED));
        vi.advanceTimersByTime(61_000);
        expect(rpc).not.toHaveBeenCalled();
        mensajeAmigable(new Error(RED));
        vi.advanceTimersByTime(4_000);
        expect(enviados()).toEqual([RED]);
    });

    it('una acción que no salió y una pantalla que no abrió se reportan aunque pasen una vez', () => {
        mensajeAmigable(new Error('Failed to send a request to the Edge Function'));
        mensajeAmigable(new Error('error loading dynamically imported module: https://x/a.js'));
        vi.advanceTimersByTime(4_000);
        expect(rpc).toHaveBeenCalledTimes(2);
    });

    it('«No se pudieron leer…» junto a un corte es el mismo corte; sola, se reporta', () => {
        mensajeAmigable(new Error('No se pudieron leer las marcas de asistencia'));
        mensajeAmigable(new Error(RED));
        vi.advanceTimersByTime(4_000);
        expect(rpc).not.toHaveBeenCalled();
        vi.advanceTimersByTime(60_000);
        mensajeAmigable(new Error('No se pudieron leer las marcas de asistencia'));
        vi.advanceTimersByTime(4_000);
        expect(enviados()).toEqual(['No se pudieron leer las marcas de asistencia']);
    });

    it('la frase «Sin internet…» que la pantalla vuelve a pasar no es otra falla', async () => {
        const { mensajeAlGuardar } = await import('@nucleo/utils/errorMessages');
        const frase = mensajeAlGuardar(new Error(RED));
        mensajeAmigable(frase);
        vi.advanceTimersByTime(60_000);
        expect(rpc).not.toHaveBeenCalled();
    });

    it('cualquier otra falla sale al momento, y al volver al frente se sigue reportando', () => {
        mensajeAmigable(new Error('No se pudo guardar: duplicate key'));
        expect(rpc).toHaveBeenCalledTimes(1);
        seVa();
        oyentes.visible.forEach((f) => f());
        mensajeAmigable(new Error('Failed to send a request to the Edge Function'));
        vi.advanceTimersByTime(4_000);
        expect(rpc).toHaveBeenCalledTimes(2);
    });
});

// Las palabras reales de cada teléfono (iPhone, medidas el 2026-12-28).
const IPHONE = 'Error: fetch failed: UnexpectedException: La conexión de red se perdió. (at ExpoModulesCore/Promise.swift:56)';
const ANDROID = 'Error: fetch failed: java.net.UnknownHostException: Unable to resolve host "x.supabase.co": No address associated with hostname';

describe.each([['iPhone', IPHONE], ['Android', ANDROID]])('en la app, con las palabras de %s', (_, texto) => {
    const guardar = () => cortes.conGuardadosCortados(() => Promise.reject(new Error(texto.replace('Error: ', ''))))(
        'https://x.supabase.co/rest/v1/approval_requests', { method: 'POST', headers: { Authorization: 'Bearer s' } },
    ).catch(() => {
        mensajeAmigable(new Error(texto));
        mensajeAmigable({ message: texto, details: texto });
    });

    it('un corte suelto no se reporta', () => {
        mensajeAmigable(new Error(texto));
        vi.advanceTimersByTime(60_000);
        expect(rpc).not.toHaveBeenCalled();
    });

    it('un guardado cortado deja UNA anotación, también si antes hubo otro corte', async () => {
        await guardar();
        vi.advanceTimersByTime(60_000);
        await guardar();
        vi.advanceTimersByTime(60_000);
        expect(enviados()).toHaveLength(2);
        expect(enviados().every((m) => m.startsWith('Guardado cortado: POST approval_requests'))).toBe(true);
    });

    it('al volver del fondo es una sola, avise primero el teléfono o el corte', async () => {
        seVa();
        await guardar();
        oyentes.visible.forEach((f) => f());
        vi.advanceTimersByTime(60_000);
        expect(rpc).not.toHaveBeenCalled(); // salió directo, al irse
        seVa();
        oyentes.visible.forEach((f) => f());
        await guardar();
        vi.advanceTimersByTime(60_000);
        expect(rpc).toHaveBeenCalledTimes(1);
    });
});

describe('un guardado que se corta sí se anota', () => {
    const base = 'https://x.supabase.co';
    const headers = { apikey: 'k', Authorization: 'Bearer s' };
    const cae = vi.fn(async (url) => { if (!String(url).endsWith('/registrar_error')) throw new TypeError('Failed to fetch'); });
    const pedir = (ruta, opciones = {}) => cortes.conGuardadosCortados(cae)(base + ruta, { headers, ...opciones }).catch((e) => e);
    beforeEach(() => { cae.mockClear(); });

    it('uno solo queda anotado, sin los filtros; una lectura no', async () => {
        expect(await pedir('/rest/v1/pedidos?dui=eq.123', { method: 'PATCH' })).toBeInstanceOf(TypeError);
        await pedir('/rest/v1/pedidos?select=*');
        vi.advanceTimersByTime(4_000);
        expect(enviados()).toEqual(['Guardado cortado: PATCH pedidos · TypeError: Failed to fetch']);
    });

    it('si lo corta la recarga, sale en el acto y lo dice', async () => {
        await pedir('/rest/v1/rpc/guardar_conteo_item', { method: 'POST' });
        seVa();
        await pedir('/rest/v1/pedidos', { method: 'POST' });
        vi.advanceTimersByTime(60_000);
        expect(rpc).not.toHaveBeenCalled();
        const salidas = cae.mock.calls.filter(([u]) => u.endsWith('/registrar_error'));
        expect(salidas.map(([, o]) => JSON.parse(o.body).mensaje)).toEqual([
            'Guardado cortado al salir: guardar_conteo_item', 'Guardado cortado al salir: POST pedidos']);
        expect(JSON.parse(salidas[0][1].body).detalle).toMatchObject({ al_salir: true, rpc: 'guardar_conteo_item' });
        expect(salidas[0][1]).toMatchObject({ keepalive: true, headers: { Authorization: 'Bearer s' } });
    });

    it('no cuenta lo que canceló la pantalla, los latidos ni pedir la dirección de un archivo', async () => {
        const c = new AbortController(); c.abort();
        await pedir('/rest/v1/pedidos', { method: 'POST', signal: c.signal });
        await pedir('/rest/v1/rpc/touch_session', { method: 'POST' });
        await pedir('/rest/v1/rpc/get_metas_dashboard', { method: 'POST' });
        await pedir('/storage/v1/object/sign/empleados/a.png', { method: 'POST' });
        await pedir('/auth/v1/token', { method: 'POST' });
        vi.advanceTimersByTime(4_000);
        expect(rpc).not.toHaveBeenCalled();
        await pedir('/storage/v1/object/payment-proofs/a.png', { method: 'POST' });
        await pedir('/rest/v1/rpc/buscar_o_crear_medico', { method: 'POST' });
        vi.advanceTimersByTime(4_000);
        expect(enviados()[0]).toMatch(/archivo en payment-proofs/);
        expect(enviados()[1]).toMatch(/buscar_o_crear_medico/);
    });
});
