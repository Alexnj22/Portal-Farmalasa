import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc, functions: { invoke: vi.fn() } } }));

const { default: PendientesDeCaja } = await import('../../src/components/caja/PendientesDeCaja');

const FILA = { clase: 'cobro_mostrador', id: '7', tipo: 'ENTRADA', monto: 12.35, concepto: 'Cobro de la preventa', donde: 'resolver', registrado_at: '2026-12-22T14:05:00Z', registrado_por: null };
const MOTIVO = 'Revisé los cobros en la caja';
beforeEach(() => rpc.mockReset());

// Otra persona ya lo resolvió: el servidor rechaza, la lista se relee y queda
// vacía. El diálogo tiene que seguir con lo escrito y con el porqué.
it('si la última fila se va al releer, «Resolver» conserva lo escrito y su respuesta', async () => {
    let filas = [FILA];
    let lecturas = 0;
    rpc.mockImplementation(async (f) => {
        if (f === 'caja_puede_resolver') return { data: true, error: null };
        if (f === 'caja_resolver_pendiente') { filas = []; return { data: null, error: { message: 'NO_PENDIENTE' } }; }
        lecturas += 1;
        return { data: filas, error: null };
    });
    render(<PendientesDeCaja sala={28} recarga={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resolver' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Sí se cobró' }));
    fireEvent.change(document.querySelector('[name="motivo"]'), { target: { value: MOTIVO } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(lecturas).toBe(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resolver' })).toBeNull());
    expect(document.querySelector('[name="motivo"]').value).toBe(MOTIVO);
    expect(screen.getByText('Ya se resolvió.')).toBeTruthy();
});
