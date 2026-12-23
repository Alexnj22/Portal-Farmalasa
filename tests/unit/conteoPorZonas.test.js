import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
let yo = 'ana';
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc: (...a) => rpc(...a), from: vi.fn(), auth: { getSession: async () => ({ data: { session: yo ? { user: { id: yo } } : null } }) } } }));
const { anotarEnConteo, colaDelConteo, enviarColaDelConteo, reintentarDelConteo, quitarDeLaColaDelConteo, terminarZona, bajarConteo, buscarEnConteo, zonasDelConteo, recontarProducto, revisionDelConteo } = await import('@nucleo/data/conteoPorZonas');

const SIN_RED = { data: null, error: { message: 'Error: fetch failed: java.net.UnknownHostException: Unable to resolve host', code: '' } };
const REGLA = { data: null, error: { code: 'P0001', message: 'CONTEO_CERRADO_NO_EDITABLE' } };
const BIEN = { data: { id: 9, item_id: 'i1', total: 3 }, error: null };
const llamadas = (n) => rpc.mock.calls.filter(([f]) => f === n);
const linea = { item_id: 'i1', cantidad: 3, zona_id: 5, nombre: 'Prueba' };

describe('la cola del conteo por zonas', () => {
    beforeEach(() => { localStorage.clear(); rpc.mockReset(); yo = 'ana'; });

    it('con señal entra y no deja nada', async () => {
        rpc.mockResolvedValue(BIEN);
        expect(await anotarEnConteo('c1', linea)).toEqual({ id: 9 });
        expect(colaDelConteo('c1')).toHaveLength(0);
    });

    it('sin señal espera, y al volver sale con la misma clave y la hora en que se contó', async () => {
        rpc.mockResolvedValue(SIN_RED);
        expect((await anotarEnConteo('c1', linea)).enEspera).toBe(true);
        const [e] = colaDelConteo('c1');
        rpc.mockReset(); rpc.mockResolvedValue(BIEN);
        expect((await enviarColaDelConteo()).enviadas).toBe(1);
        expect(llamadas('conteo_anotar')[0][1]).toMatchObject({ p_clave: e.clave, p_contado_el: e.contado_el });
        expect(colaDelConteo('c1')).toHaveLength(0);
    });

    it('la base ocupada o la sesión vencida se reintentan; no cuentan como rechazo', async () => {
        for (const error of [{ code: '57014', message: 'canceling statement' }, { code: 'PGRST301', message: 'JWT expired' }]) {
            rpc.mockResolvedValue({ data: null, error });
            expect((await anotarEnConteo('c1', linea)).enEspera).toBe(true);
        }
        expect(colaDelConteo('c1').every((x) => !x.error)).toBe(true);
    });

    it('lo que la base rechaza en el momento lo dice y no se queda; si pasa al reenviar, se queda con su motivo', async () => {
        rpc.mockResolvedValue(REGLA);
        expect((await anotarEnConteo('c1', linea)).error).toMatch(/ya se cerró/);
        expect(colaDelConteo('c1')).toHaveLength(0);
        rpc.mockResolvedValue(SIN_RED); await anotarEnConteo('c1', linea);
        rpc.mockReset(); rpc.mockResolvedValue(REGLA);
        expect((await enviarColaDelConteo()).errores).toBe(1);
        await enviarColaDelConteo();
        const [e] = colaDelConteo('c1');
        expect([e.error.length > 0, llamadas('conteo_anotar').length]).toEqual([true, 1]);
        rpc.mockResolvedValue(BIEN);
        expect((await reintentarDelConteo(e.clave)).enviadas).toBe(1);
        rpc.mockResolvedValue(SIN_RED); await anotarEnConteo('c1', linea);
        quitarDeLaColaDelConteo(colaDelConteo('c1')[0].clave);
        expect(colaDelConteo('c1')).toHaveLength(0);
    });

    it('lo que contó otra persona en el mismo equipo no sale a nombre de quien entró', async () => {
        rpc.mockResolvedValue(SIN_RED); await anotarEnConteo('c1', linea);
        yo = 'beto'; rpc.mockReset(); rpc.mockResolvedValue(BIEN);
        expect(await enviarColaDelConteo()).toMatchObject({ enviadas: 0, deOtraPersona: 1 });
        yo = 'ana';
        expect((await enviarColaDelConteo()).enviadas).toBe(1);
    });

    it('al corregir algo que todavía espera, sale una sola y dice cuál reemplaza', async () => {
        rpc.mockResolvedValue(SIN_RED); await anotarEnConteo('c1', linea);
        const [vieja] = colaDelConteo('c1');
        expect((await anotarEnConteo('c1', { ...linea, cantidad: 5, reemplaza: [vieja, { id: 4 }] })).enEspera).toBe(true);
        expect(colaDelConteo('c1').map((x) => x.cantidad)).toEqual([5]);
        rpc.mockReset(); rpc.mockResolvedValue(BIEN);
        expect((await enviarColaDelConteo()).enviadas).toBe(1);
        expect(llamadas('conteo_anotar')[0][1].p_reemplaza).toEqual([{ id: null, clave: vieja.clave }, { id: 4, clave: null }]);
        expect(colaDelConteo('c1')).toHaveLength(0);
    });

    it('sin señal se entra con las últimas zonas vistas', async () => {
        rpc.mockResolvedValue({ data: { zonas: [{ id: 5 }] }, error: null }); await zonasDelConteo('c1');
        rpc.mockResolvedValue(SIN_RED);
        expect(await zonasDelConteo('c1')).toMatchObject({ zonas: [{ id: 5 }], recordado: true });
        expect(await zonasDelConteo('c2')).toMatchObject({ deRed: true });
    });

    it('sin espacio y sin señal lo dice: no promete que espera', async () => {
        rpc.mockResolvedValue(SIN_RED);
        const lleno = vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
        const r = await anotarEnConteo('c1', linea); lleno.mockRestore();
        expect(r.error).toMatch(/No se guardó/);
    });

    it('no termina la zona si queda algo por enviar', async () => {
        rpc.mockResolvedValue(SIN_RED); await anotarEnConteo('c1', linea);
        expect((await terminarZona(5)).faltan).toBe(1);
        expect(llamadas('conteo_zona_terminar')).toHaveLength(0);
        rpc.mockResolvedValue({ data: { ok: true, estado: 'LISTA' }, error: null });
        expect((await terminarZona(5)).estado).toBe('LISTA');
    });

    it('lo descargado se busca sin señal, por código con o sin cero y por nombre', async () => {
        rpc.mockResolvedValue({ data: { version: 1, productos: [
            { id: 1, nombre: 'ACETAMINOFEN 500MG', laboratorio: 'X', codigos: ['0741234567890'] }, { id: 2, nombre: 'IBUPROFENO', laboratorio: 'X', codigos: [] }] }, error: null });
        await bajarConteo('c1');
        rpc.mockResolvedValue(SIN_RED);
        expect((await bajarConteo('c1')).recordado).toBe(true);
        expect(buscarEnConteo('c1', '741234567890')).toMatchObject({ porCodigo: [{ id: 1 }], porNombre: [] });
        expect(buscarEnConteo('c1', 'ibupro').porNombre.map((p) => p.id)).toEqual([2]);
        expect(buscarEnConteo('c1', null, 2).porId.id).toBe(2);
        expect((await bajarConteo('c2')).error).toMatch(/Sin señal/);
    });
});

describe('revisar el conteo', () => {
    beforeEach(() => rpc.mockReset());
    it('el recuento manda una parte por precio y dice por qué no se pudo', async () => {
        rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'RECUENTO_MISMO_CONTADOR' } });
        const partes = [{ cantidad: 2, precio: 1.5, precio_unidades: 1 }, { cantidad: 3, precio: 1.75, precio_unidades: 1 }];
        expect(await recontarProducto('i1', partes)).toEqual({ error: 'Lo contaste tú. El recuento lo hace otra persona.', deRed: false });
        expect(llamadas('conteo_recontar')[0][1]).toMatchObject({ p_item_id: 'i1', p_partes: partes });
    });
    it('sin señal la revisión lo dice', async () => {
        rpc.mockResolvedValue(SIN_RED);
        expect(await revisionDelConteo('c1')).toMatchObject({ deRed: true });
    });
});
