import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

/* Las salidas sin confirmar de una sucursal (D2/D4, 2026-12-21). Lo que no se
 * puede romper: sólo una respuesta clara olvida la del equipo, una lectura
 * fallida no es «no hay», y la de un día cerrado no frena. */
const lectura = vi.fn();
const destino = vi.fn();
vi.mock('@nucleo/data/bolsas', () => ({
    fetchSalidasSinConfirmar: (...a) => lectura(...a),
    fetchDestinoDeSalida: (...a) => destino(...a),
}));

const anotar = vi.fn();
vi.mock('@nucleo/data/audit', () => ({ anotar: (...a) => anotar(...a) }));
const { useSalidasSinConfirmar } = await import('@nucleo/hooks/useSalidasSinConfirmar');
const { hoySV } = await import('@nucleo/utils/fecha');
const { guardarSalidaSinConfirmar, leerSalidaSinConfirmar, olvidarSalidaSinConfirmar } = await import('@nucleo/utils/salidaSinConfirmar');

const mia = { dia: hoySV(), clave: 'k', monto: 10, etiqueta: 'Remesa', caja: { clave: 'k' }, bolsa: null };
const fila = (x) => ({ movimiento: 7, clave_envio: 'otra', monto: 5, concepto: 'x', estado: 'sin_confirmar', registrado_por: null, operacion_bolsa: null, ...x });

describe('useSalidasSinConfirmar', () => {
    beforeEach(() => { olvidarSalidaSinConfirmar(3); lectura.mockReset(); destino.mockReset(); });

    it('confirmada: se olvida la del equipo y avisa una vez', async () => {
        guardarSalidaSinConfirmar(3, mia);
        lectura.mockResolvedValue({ ok: true, filas: [] });
        destino.mockResolvedValue({ estado: 'confirmada', movimiento: { id: 7 } });
        const alResolver = vi.fn();
        const { result } = renderHook(() => useSalidasSinConfirmar(3, { alResolver }));
        await waitFor(() => expect(alResolver).toHaveBeenCalledTimes(1));
        expect(alResolver.mock.calls[0][1].clave).toBe('k');
        expect(leerSalidaSinConfirmar(3)).toBeNull();
        await waitFor(() => expect(result.current.bloquea).toBe(false));
    });

    it('si no se sabe, o el servidor no la recibió, se queda y frena', async () => {
        for (const estado of ['no_esta', 'no_se_sabe', 'sin_confirmar']) {
            guardarSalidaSinConfirmar(3, mia);
            lectura.mockResolvedValue({ ok: true, filas: [] });
            destino.mockClear(); destino.mockResolvedValue({ estado, movimiento: null });
            const { result, unmount } = renderHook(() => useSalidasSinConfirmar(3));
            await waitFor(() => expect(destino).toHaveBeenCalled());
            expect(leerSalidaSinConfirmar(3)?.clave).toBe('k');
            expect(result.current.bloquea).toBe(true);
            unmount();
        }
    });

    it('una lectura fallida no olvida nada y se dice', async () => {
        guardarSalidaSinConfirmar(3, mia);
        lectura.mockResolvedValue({ ok: false, filas: [] });
        const { result } = renderHook(() => useSalidasSinConfirmar(3));
        await waitFor(() => expect(result.current.fallo).toBe(true));
        expect(destino).not.toHaveBeenCalled();
        expect(leerSalidaSinConfirmar(3)?.clave).toBe('k');
    });

    it('sin nada en el equipo, una lectura fallida se reintenta sola', async () => {
        vi.useFakeTimers();
        try {
            lectura.mockResolvedValueOnce({ ok: false, filas: [] }).mockResolvedValue({ ok: true, filas: [fila()] });
            const { result } = renderHook(() => useSalidasSinConfirmar(3));
            await act(async () => { await vi.advanceTimersByTimeAsync(10); });
            expect(result.current.fallo).toBe(true);
            await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
            expect(result.current.fallo).toBe(false);
            expect(result.current.bloquea).toBe(true);
        } finally { vi.useRealTimers(); }
    });

    it('la que anotó otro equipo también frena; la de un día cerrado, no', async () => {
        lectura.mockResolvedValue({ ok: true, filas: [fila()] });
        const { result } = renderHook(() => useSalidasSinConfirmar(3));
        await waitFor(() => expect(result.current.bloquea).toBe(true));
        lectura.mockResolvedValue({ ok: true, filas: [fila({ estado: 'dia_cerrado' })] });
        await act(async () => { await result.current.releer(); });
        expect(result.current.bloquea).toBe(false);
        expect(result.current.pendientes).toHaveLength(1);
    });

    it('en pausa no resuelve: el envío en curso manda', async () => {
        guardarSalidaSinConfirmar(3, mia);
        lectura.mockResolvedValue({ ok: true, filas: [] });
        destino.mockResolvedValue({ estado: 'confirmada', movimiento: {} });
        const alResolver = vi.fn();
        renderHook(() => useSalidasSinConfirmar(3, { alResolver, pausa: true }));
        await waitFor(() => expect(destino).toHaveBeenCalled());
        await act(async () => {});
        expect(alResolver).not.toHaveBeenCalled();
        expect(leerSalidaSinConfirmar(3)?.clave).toBe('k');
    });

    it('de otro día y que nunca llegó: no frena, y se quita sólo si quedó anotado', async () => {
        guardarSalidaSinConfirmar(3, { ...mia, dia: '2026-01-05' });
        lectura.mockResolvedValue({ ok: true, filas: [] });
        destino.mockResolvedValue({ estado: 'no_esta', movimiento: null });
        const { result } = renderHook(() => useSalidasSinConfirmar(3));
        await waitFor(() => expect(result.current.pendientes[0]?.estado).toBe('dia_cerrado'));
        expect(result.current.bloquea).toBe(false);
        anotar.mockResolvedValueOnce(null);
        await act(async () => { expect(await result.current.quitar(result.current.pendientes[0])).toBe(false); });
        expect(result.current.pendientes).toHaveLength(1);
        anotar.mockResolvedValueOnce({ id: 1 });
        await act(async () => { expect(await result.current.quitar(result.current.pendientes[0])).toBe(true); });
        expect(anotar).toHaveBeenLastCalledWith('SALIDA_SIN_CONFIRMAR_QUITADA', 'k', expect.objectContaining({ sala: 3, dia: '2026-01-05' }));
        expect(leerSalidaSinConfirmar(3)).toBeNull();
        expect(result.current.pendientes).toHaveLength(0);
    });

    it('la que la caja rechazó por ser de otro día pasa a revisión: no se olvida ni frena', async () => {
        guardarSalidaSinConfirmar(8, mia);
        lectura.mockResolvedValue({ ok: true, filas: [] });
        destino.mockResolvedValue({ estado: 'no_esta', movimiento: null });
        const { result } = renderHook(() => useSalidasSinConfirmar(8));
        await waitFor(() => expect(result.current.bloquea).toBe(true));
        act(() => { expect(result.current.apartar({ ...mia, bolsaAnulada: true })).toBe(true); });
        expect(result.current.bloquea).toBe(false);
        expect(result.current.pendientes).toMatchObject([{ clave: 'k', estado: 'dia_cerrado', bolsaAnulada: true }]);
        expect(leerSalidaSinConfirmar(8)).toBeNull();
    });

    it('de otro día pero sin poder preguntar en qué quedó: sigue frenando', async () => {
        guardarSalidaSinConfirmar(3, { ...mia, dia: '2026-01-05' });
        lectura.mockResolvedValue({ ok: true, filas: [] });
        destino.mockResolvedValue({ estado: 'no_se_sabe', movimiento: null });
        const { result } = renderHook(() => useSalidasSinConfirmar(3));
        await waitFor(() => expect(destino).toHaveBeenCalled());
        expect(result.current.bloquea).toBe(true);
    });

    it('si el equipo no deja guardar, lo dice y la sigue confirmando', async () => {
        lectura.mockResolvedValue({ ok: true, filas: [] });
        destino.mockResolvedValue({ estado: 'confirmada', movimiento: { id: 9 } });
        const alResolver = vi.fn();
        const { result } = renderHook(() => useSalidasSinConfirmar(3, { alResolver }));
        await act(async () => {});
        const circular = { ...mia }; circular.yo = circular;
        act(() => result.current.guardar(circular));
        expect(result.current.noSeGuardo).toBe(true);
        expect(result.current.bloquea).toBe(true);
        await act(async () => { await result.current.releer(); });
        expect(alResolver).toHaveBeenCalledTimes(1);
        expect(result.current.noSeGuardo).toBe(false);
    });
});
