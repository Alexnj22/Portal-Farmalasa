import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { cleanup, render, renderHook, screen, waitFor, act } from '@testing-library/react';

// Al cambiar lo que se pide, lo anterior deja de verse al instante y una
// respuesta tardía de la consulta vieja no pisa a la nueva.
const m = vi.hoisted(() => ({ voucher: vi.fn(), reservas: vi.fn() }));
vi.mock('@nucleo/data/creditos', () => ({ fetchVentasParaVoucher: m.voucher }));
vi.mock('@nucleo/data/reservas', async (real) => ({ ...(await real()), fetchReservasDeSucursal: m.reservas }));

import { useVentasParaVoucher } from '@nucleo/hooks/useVentasParaVoucher';
import ReservasTerminadas from '../../src/views/dashboard/ReservasTerminadas';

beforeEach(() => { m.voucher.mockReset(); m.reservas.mockReset(); });
afterEach(cleanup);

describe('useVentasParaVoucher', () => {
  it('sin monto suelta lo encontrado, y no vuelve al escribir otro', async () => {
    m.voucher.mockResolvedValueOnce({ ok: true, ventas: [{ id: 1, clase: 'venta' }] });
    const { result, rerender } = renderHook((p) => useVentasParaVoucher({ sala: 4, activo: true, ...p }), { initialProps: { sobra: 5 } });
    await waitFor(() => expect(result.current.elegida?.id).toBe(1));
    rerender({ sobra: 0 });
    expect(result.current.ventas).toEqual([]);
    expect(result.current.elegida).toBeNull();
    m.voucher.mockReturnValue(new Promise(() => {}));
    rerender({ sobra: 7 });
    expect(result.current.ventas).toEqual([]);
    expect(result.current.elegida).toBeNull();
  });
});

describe('ReservasTerminadas', () => {
  it('al cambiar de sucursal no deja las de la otra', async () => {
    const soltar = {};
    m.reservas.mockImplementation((sala) => new Promise((ok) => { soltar[sala] = ok; }));
    const fila = (cliente) => ({ id: cliente, pedido: cliente, cliente, producto: 'X', cantidad: 1, estado: 'cancelada', cancelada_at: new Date().toISOString() });
    const { rerender } = render(<ReservasTerminadas sala={4} />);
    await act(async () => soltar[4]([fila('Ana')]));
    expect(screen.queryAllByText('Ana').length).toBeGreaterThan(0);
    rerender(<ReservasTerminadas sala={25} />);
    expect(screen.queryAllByText('Ana')).toHaveLength(0);
    await act(async () => soltar[4]([fila('Ana')]));
    await act(async () => soltar[25]([fila('Beto')]));
    expect(screen.queryAllByText('Ana')).toHaveLength(0);
    expect(screen.queryAllByText('Beto').length).toBeGreaterThan(0);
  });
});
