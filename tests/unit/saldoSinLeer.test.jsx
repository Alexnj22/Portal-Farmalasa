// Si no se pudo buscar el saldo a favor de un código, se dice: antes parecía
// que el cliente no tenía saldo en ninguna sucursal.
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
const respuestas = {};
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: respuestas[nombre] ?? [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) },
    functions: { invoke: async () => ({ data: null, error: { message: 'x' } }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA', branchId: 1, branch_id: 1 }, hasPermission: () => true, getScope: () => 'BRANCH' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { default: WidgetReservas } = await import('../../src/views/dashboard/WidgetReservas');
const { useStaffStore } = await import('@nucleo/store/staffStore');

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    falla.clear();
    useStaffStore.setState({ branches: [{ id: 1, name: 'La Popular', type: 'FARMACIA' }, { id: 2, name: 'Salud 1', type: 'FARMACIA' }], employees: [] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('dice que no se pudo buscar el saldo, y al volver a intentar se quita', async () => {
    falla.add('saldo_favor_buscar');
    render(<MemoryRouter><WidgetReservas completa sala={1} codigo="P-ABC123" /></MemoryRouter>);
    await screen.findByText(/No se pudo buscar si ese código tiene saldo a favor/);
    expect(screen.queryByText(/No hay una reserva abierta con ese código/)).toBeNull();
    falla.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    await waitFor(() => expect(screen.queryByText(/No se pudo buscar/)).toBeNull());
});

it('si se buscó y no hay, no aparece el aviso', async () => {
    render(<MemoryRouter><WidgetReservas completa sala={1} codigo="P-ABC123" /></MemoryRouter>);
    await screen.findByText('Sin reservas');
    expect(screen.queryByText(/No se pudo buscar/)).toBeNull();
});
