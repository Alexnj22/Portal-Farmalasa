// Si no se pudo buscar el saldo a favor de un código, se dice: antes parecía
// que el cliente no tenía saldo en ninguna sucursal.
import { readFileSync } from 'node:fs';
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
const respuestas = {};
let atrasada = null;   // mientras tenga algo, la búsqueda del saldo no contesta
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(nombre === 'saldo_favor_buscar' ? atrasada : null).then(() => (falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: respuestas[nombre] ?? [], error: null, count: 0 })).then(ok, mal)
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
    falla.clear(); atrasada = null; delete respuestas.reservas_de_sucursal;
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

it('mientras busca dice «Buscando…» y no afirma que no hay reserva', async () => {
    // Otra reserva abierta: con la lista vacía la pantalla es otra.
    respuestas.reservas_de_sucursal = [{ id: 7, pedido: 'P-ZZZ999', branch_id: 1, estado: 'por_preparar', producto: 'Suero', cantidad: 1, created_at: '2026-12-26T15:00:00Z' }];
    let contesta;
    atrasada = new Promise((ok) => { contesta = ok; });
    render(<MemoryRouter><WidgetReservas completa sala={1} codigo="P-ABC123" /></MemoryRouter>);
    await screen.findByText('Buscando…');
    expect(screen.queryByText(/No hay una reserva abierta/)).toBeNull();
    contesta();
    await screen.findByText(/No hay una reserva abierta con ese código/);
    expect(screen.queryByText('Buscando…')).toBeNull();
});

it('el mismo código otra vez también dice «Buscando…» hasta que conteste', async () => {
    respuestas.reservas_de_sucursal = [{ id: 7, pedido: 'P-ZZZ999', branch_id: 1, estado: 'por_preparar', producto: 'Suero', cantidad: 1, created_at: '2026-12-26T15:00:00Z' }];
    render(<MemoryRouter><WidgetReservas completa sala={1} /></MemoryRouter>);
    const campo = await screen.findByLabelText('Buscar una reserva por su código');
    fireEvent.change(campo, { target: { value: 'P-ABC123' } });
    await screen.findByText(/No hay una reserva abierta con ese código/);
    fireEvent.change(campo, { target: { value: '' } });
    await waitFor(() => expect(screen.queryByText(/No hay una reserva abierta/)).toBeNull());
    atrasada = new Promise(() => {});
    fireEvent.change(campo, { target: { value: 'P-ABC123' } });
    await screen.findByText('Buscando…');
    expect(screen.queryByText(/No hay una reserva abierta/)).toBeNull();
});

it('la app espera la misma respuesta antes de decir que no hay', () => {
    const app = readFileSync('apps/mobile/app/reservas-sala.js', 'utf8');
    const linea = app.split('\n').find((l) => l.includes('No hay una reserva abierta con ese código'));
    expect(linea).toContain('!buscandoSaldo');
    expect(app).toMatch(/setSaldosDeFuera\(\[\]\);.*\n\s*setContestada\(''\);/);
    expect(app).toMatch(/visibles\.length && buscandoSaldo \?.*Buscando…/);
});
