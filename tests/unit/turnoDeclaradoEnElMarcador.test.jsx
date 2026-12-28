// Quien marca en su día libre declara sus horas. Si no se guardaron, la entrada
// queda igual, pero el marcador lo dice.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

const rpc = vi.fn();
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc: (...a) => rpc(...a) } }));
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: false }) }));

const { useTimeClockEngine } = await import('@nucleo/hooks/useTimeClockEngine');

const ANA = { id: 'e1', name: 'Ana Paz', first_names: 'Ana', last_names: 'Paz' };

async function declarar(respuesta) {
    rpc.mockImplementation((nombre) => Promise.resolve(
        nombre === 'kiosco_declarar_turno' ? respuesta : { data: { ok: true }, error: null }));
    const registrarMarcaje = vi.fn().mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useTimeClockEngine({ registrarMarcaje }));
    await act(async () => { result.current.setSelfDeclareData({ employee: ANA, customConfig: { config: {} }, kioskData: null, skipMetadata: null }); });
    await act(async () => { await result.current.submitSelfDeclare('08:00', '17:00'); });
    return { texto: result.current.feedback?.subtext ?? '', registrarMarcaje };
}

beforeEach(() => {
    cleanup();
    rpc.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('kiosk_config', JSON.stringify({ deviceId: 'd1', deviceToken: 'tok' }));
});

describe('el turno declarado en el marcador', () => {
    it.each([
        ['el servidor contesta que no lo guardó', { data: { ok: false, motivo: 'NO_GUARDADO' }, error: null }],
        ['no hubo respuesta', { data: null, error: { message: 'Failed to fetch' } }],
    ])('%s: la entrada queda y se lo dice', async (_, respuesta) => {
        const { texto, registrarMarcaje } = await declarar(respuesta);
        expect(registrarMarcaje).toHaveBeenCalledTimes(1);
        expect(texto).toContain('Tu horario de hoy no se guardó');
    });

    it('guardado: no dice nada de más', async () => {
        const { texto, registrarMarcaje } = await declarar({ data: { ok: true }, error: null });
        expect(registrarMarcaje).toHaveBeenCalledTimes(1);
        expect(texto).not.toContain('no se guardó');
    });
});
