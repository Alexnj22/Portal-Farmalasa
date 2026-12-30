// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { leer } = vi.hoisted(() => ({ leer: vi.fn() }));
vi.mock('@nucleo/data/inventarioInicial', () => ({ cargaDeInventarioInicial: leer }));
const { useCargaDeInventarioInicial } = await import('@nucleo/hooks/useCargaDeInventarioInicial');

const pasa = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => { vi.useFakeTimers(); leer.mockReset(); });
afterEach(() => vi.useRealTimers());

it('sin permiso no vuelve a preguntar', async () => {
    leer.mockResolvedValue({ avance: null, error: 'Tu cargo no puede ver esto.', dePaso: false });
    renderHook(() => useCargaDeInventarioInicial('c'));
    await pasa(3600000);
    expect(leer).toHaveBeenCalledTimes(1);
});
it('sin señal espera cada vez más y se detiene a la sexta', async () => {
    leer.mockResolvedValue({ avance: null, error: 'Sin señal.', dePaso: true });
    renderHook(() => useCargaDeInventarioInicial('c'));
    await pasa(20000); expect(leer).toHaveBeenCalledTimes(2);
    await pasa(20000); expect(leer).toHaveBeenCalledTimes(2);
    await pasa(20000); expect(leer).toHaveBeenCalledTimes(3);
    await pasa(3600000); expect(leer).toHaveBeenCalledTimes(6);
});
it('mientras la carga sigue lee cada 20 segundos, y al terminar para', async () => {
    leer.mockResolvedValueOnce({ avance: { texto: 'a', sigue: true }, error: null }).mockResolvedValue({ avance: { texto: 'b', sigue: false }, error: null });
    const { result } = renderHook(() => useCargaDeInventarioInicial('c'));
    await pasa(0); expect(result.current.texto).toBe('a');
    await pasa(20000); expect(result.current.texto).toBe('b');
    await pasa(3600000); expect(leer).toHaveBeenCalledTimes(2);
});
