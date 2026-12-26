import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc: (...a) => rpc(...a) } }));
const { latirEnElServidor } = await import('@nucleo/data/auth');

describe('el latido con el número del equipo', () => {
    beforeEach(() => rpc.mockReset());
    it('manda el equipo una sola vez', async () => {
        rpc.mockResolvedValue({ error: null });
        await latirEnElServidor('app', 'e1');
        expect(rpc.mock.calls).toEqual([['touch_session', { p_device_class: 'app', p_equipo: 'e1' }]]);
    });
    it('con la función vieja, el latido llega igual', async () => {
        rpc.mockResolvedValueOnce({ error: { code: 'PGRST202' } }).mockResolvedValueOnce({ error: null });
        const r = await latirEnElServidor('navegador', 'e1');
        expect(r.error).toBeNull();
        expect(rpc.mock.calls[1]).toEqual(['touch_session', { p_device_class: 'navegador' }]);
    });
    it('con otro error no se repite', async () => {
        for (const code of ['57014', '42501', '', undefined]) {
            rpc.mockReset(); rpc.mockResolvedValue({ error: { code } });
            await latirEnElServidor('navegador', 'e1');
            expect(rpc).toHaveBeenCalledTimes(1);
        }
    });
});
