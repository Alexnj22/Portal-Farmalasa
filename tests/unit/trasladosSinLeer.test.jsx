// Si no se puede leer qué sucursales cubre la mía, o si me propusieron otro
// lote, se dice: antes la lista salía recortada y parecía completa.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
let cuenta = 0;
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: [], error: null, count: nombre === 'approval_requests' ? cuenta : 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) },
    functions: { invoke: async () => ({ data: null, error: { message: 'x' } }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA', branchId: 1, branch_id: 1 }, hasPermission: () => true, getScope: () => 'BRANCH' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { default: WidgetTransferRequests } = await import('../../src/views/dashboard/WidgetTransferRequests');
const { default: PropuestasDeLote } = await import('../../src/views/traslados/PropuestasDeLote');
const { fetchSalasQueCubro } = await import('@nucleo/data/traslados');

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); falla.clear(); cuenta = 0; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('traslados sin leer', () => {
    it('sin cobertura es [], sin lectura es null', async () => {
        expect(await fetchSalasQueCubro(1)).toEqual([]);
        falla.add('salas_que_cubre_ahora');
        expect(await fetchSalasQueCubro(1)).toBeNull();
    });

    it('la baldosa no dice «Sin traslados» si no supo qué sucursales cubre', async () => {
        falla.add('salas_que_cubre_ahora');
        const { container } = render(<MemoryRouter><WidgetTransferRequests /></MemoryRouter>);
        await waitFor(() => expect(container.textContent).toMatch(/No se pudo/));
        expect(container.textContent).not.toMatch(/Sin traslados/);
    });

    it('si sólo faltó la cobertura, el número que sí se leyó se ve con su aviso', async () => {
        cuenta = 3;
        falla.add('salas_que_cubre_ahora');
        const { container } = render(<MemoryRouter><WidgetTransferRequests /></MemoryRouter>);
        await waitFor(() => expect(container.textContent).toMatch(/3.*por contestar/));
        expect(screen.getByLabelText(/Puede faltar algún traslado/)).toBeTruthy();
    });

    it('con todo leído y nada pendiente, la baldosa sigue como antes', async () => {
        const { container } = render(<MemoryRouter><WidgetTransferRequests /></MemoryRouter>);
        await waitFor(() => expect(container.textContent).toMatch(/Sin traslados/));
        expect(container.textContent).not.toMatch(/No se pudo/);
    });

    it('las propuestas de lote sin leer avisan y se quitan al volver a intentar', async () => {
        falla.add('traslado_propuestas_de_mi_sala');
        const { container } = render(<PropuestasDeLote />);
        await screen.findByText(/No se pudo ver si te propusieron otro lote/);
        falla.clear();
        fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
        await waitFor(() => expect(container.textContent).toBe(''));
    });
});
