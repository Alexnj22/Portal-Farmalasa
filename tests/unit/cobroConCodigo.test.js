// En qué quedó un cobro que no salió: lo dice el servidor, y sin su código es «no se sabe».
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { functions: { invoke }, rpc: vi.fn(), from: vi.fn() } }));
import { cobrarPreventa, estadoDelCobro } from '@nucleo/data/preventas';

const no = (status, cuerpo) => ({ data: null, error: { name: 'FunctionsHttpError', message: 'non-2xx', context: { status, json: async () => cuerpo } } });
beforeEach(() => { invoke.mockReset(); });

describe('cobrarPreventa', () => {
    it('cada toque lleva su intento y lo devuelve, también si falla la red', async () => {
        invoke.mockResolvedValueOnce({ data: { ok: true, total: 1 }, error: null });
        const a = await cobrarPreventa(7, 5);
        expect(a.intento).toMatch(/^[0-9a-f-]{36}$/);
        expect(invoke.mock.calls[0][1].body).toMatchObject({ accion: 'cobrar', preventa_id: 7, intento: a.intento });
        expect(invoke.mock.calls[0][1].body).not.toHaveProperty('copago');
        invoke.mockResolvedValueOnce({ data: null, error: { name: 'FunctionsFetchError', message: 'red' } });
        const b = await cobrarPreventa(7, 5);
        expect(b).toMatchObject({ ok: false, codigo: 'NO_SE_SABE', sinSaber: true });
        expect(b.intento).not.toBe(a.intento);
    });
    it('el código manda sobre el número de la respuesta', async () => {
        invoke.mockResolvedValueOnce(no(502, { ok: false, codigo: 'NO_SE_COBRO', error: 'La caja no abre.' }));
        const a = await cobrarPreventa(7, 5);
        expect(a.codigo).toBe('NO_SE_COBRO');
        expect(a.sinSaber).toBeUndefined();
        invoke.mockResolvedValueOnce(no(409, { ok: false, codigo: 'NO_SE_SABE', error: 'x' }));
        expect(await cobrarPreventa(7, 5)).toMatchObject({ codigo: 'NO_SE_SABE', sinSaber: true });
    });
    it('un error sin código no se da por «no se cobró»', async () => {
        invoke.mockResolvedValueOnce(no(500, { error: 'algo' }));
        expect((await cobrarPreventa(7, 5)).codigo).toBe('NO_SE_SABE');
    });
    it('pasa con qué quedó guardada, el copago y terminar con la guardada', async () => {
        invoke.mockResolvedValueOnce(no(409, { ok: false, codigo: 'GUARDADA_CON_OTRA_FORMA', guardada_con: { pago: 'tarjeta', total: 3 }, error: 'x' }));
        const r = await cobrarPreventa(7, 5, 'contado', {}, { copago: { monto: 2 }, conLaGuardada: true });
        expect(r.guardada_con).toEqual({ pago: 'tarjeta', total: 3 });
        expect(invoke.mock.calls[0][1].body).toMatchObject({ copago: { monto: 2 }, con_la_guardada: true });
    });
});

it('estadoDelCobro sólo pregunta, con el intento si lo hay', async () => {
    invoke.mockResolvedValue({ data: { ok: true, estado: 'sin_cobro' }, error: null });
    await estadoDelCobro(7);
    await estadoDelCobro(7, { intento: 'abc' });
    expect(invoke.mock.calls.map((c) => c[1].body)).toEqual([{ accion: 'estado_cobro', preventa_id: 7 }, { accion: 'estado_cobro', preventa_id: 7, intento: 'abc' }]);
});
