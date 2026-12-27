// Si no se pudo leer la bitácora del sistema, lo dice en vez de «Sin registros»
// o de mostrar lo viejo como si fuera lo último.
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
let filas = [];
let sinEspacio = null;
vi.mock('@plataforma/almacen', async (original) => {
    const real = await original();
    return { ...real, guardar: (...a) => (sinEspacio ? sinEspacio(...a) : real.guardar(...a)) };
});
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: nombre === 'audit_logs' ? filas : [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA' }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { ThemeProvider } = await import('../../src/plataforma/ThemeContext');
const { default: AuditView } = await import('../../src/views/AuditView');
const { useStaffStore } = await import('@nucleo/store/staffStore');

let hora = 1e12;
beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Date, 'now').mockImplementation(() => (hora += 5000)); // la tienda no relee dos veces en 1.5 s
    falla.clear(); filas = []; sinEspacio = null;
    useStaffStore.setState({ auditLog: [], auditLogError: null });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const abrir = () => render(<ThemeProvider><MemoryRouter><AuditView /></MemoryRouter></ThemeProvider>);

it('sin leer no dice «Sin registros» y deja volver a intentar', async () => {
    falla.add('audit_logs');
    abrir();
    await screen.findByText(/No se pudo leer la bitácora/);
    expect(screen.queryByText('Sin registros')).toBeNull();
    falla.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    await waitFor(() => expect(screen.getByText('Sin registros')).toBeTruthy());
});

it('con filas de antes, avisa que pueden estar atrasadas', async () => {
    useStaffStore.setState({ auditLog: [{ id: 'a1', action: 'LOGIN', user_name: 'ANA', created_at: '2026-12-27T12:00:00Z', details: {} }] });
    falla.add('audit_logs');
    abrir();
    expect(await screen.findByText(/puede estar atrasado/)).toBeTruthy();
});

it('si el navegador no tiene espacio para guardar la copia, no dice que falló la lectura', async () => {
    filas = [{ id: 'a2', action: 'LOGIN', user_name: 'BEATRIZ', created_at: '2026-12-27T12:00:00Z', details: {} }];
    sinEspacio = vi.fn(() => { throw new DOMException('lleno', 'QuotaExceededError'); });
    abrir();
    expect((await screen.findAllByText(/BEATRIZ/i)).length).toBeGreaterThan(0);
    expect(sinEspacio).toHaveBeenCalled();
    expect(useStaffStore.getState().auditLogError).toBeNull();
    expect(screen.queryByText(/No se pudo leer/)).toBeNull();
});
