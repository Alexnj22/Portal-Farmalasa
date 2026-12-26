// Una lista de solicitudes que no se pudo leer nunca dice «Todo al día».
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const CAIDA = { message: 'canceling statement due to statement timeout', code: '57014' };
let caida = null;
const consulta = (tabla) => {
    const r = tabla === caida ? { data: null, error: CAIDA } : { data: [], error: null };
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then' ? (ok) => Promise.resolve(r).then(ok) : q), apply: () => q });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta(''), removeChannel: () => {} } }));
const sesion = { user: { id: 'e1', branchId: 1 }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { useStaffStore } = await import('@nucleo/store/staffStore');
const { default: RequestsView } = await import('../../src/views/RequestsView');
const { default: EmployeeDocumentsView } = await import('../../src/views/employee/EmployeeDocumentsView');

const inicial = useStaffStore.getState();
beforeEach(() => { caida = null; vi.spyOn(console, 'error').mockImplementation(() => {}); useStaffStore.setState(inicial, true); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const abrir = (que) => render(<MemoryRouter>{que}</MemoryRouter>);

it('sin la lista, avisa y vuelve a intentar', async () => {
    caida = 'approval_requests';
    abrir(<RequestsView ambito="sucursal" />);
    expect(await screen.findByText('No se pudieron cargar las solicitudes')).toBeTruthy();
    expect(screen.queryByText('Todo al día')).toBeNull();
    caida = null;
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    expect(await screen.findByText('Todo al día')).toBeTruthy();
});
it('sin las de Mín/Máx, tampoco dice que está al día', async () => {
    caida = 'minmax_change_requests';
    abrir(<RequestsView ambito="sucursal" />);
    expect(await screen.findByText('No se pudieron cargar las solicitudes de Mín/Máx.')).toBeTruthy();
    await waitFor(() => expect(useStaffStore.getState().isLoadingRequests).toBe(false));
    expect(screen.queryByText('Todo al día')).toBeNull();
});
it('si no se leen las personas de la sucursal, la lista cuenta como fallida', async () => {
    caida = 'employees';
    await useStaffStore.getState().fetchRequests({ branchId: 1 });
    expect(useStaffStore.getState().requestsError).toEqual(CAIDA);
});
it('Mis documentos avisa en vez de decir que no hay', async () => {
    caida = 'approval_requests';
    abrir(<EmployeeDocumentsView />);
    expect(await screen.findByText('No se pudieron cargar los documentos de tus solicitudes.')).toBeTruthy();
    expect(screen.queryByText('Sin documentos aún')).toBeNull();
});
