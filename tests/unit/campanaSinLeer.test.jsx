// Si no se pudieron leer las notificaciones, la campana lo dice en vez de
// «Todo al día», y al volver a intentar se quita.
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA' }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { default: NotificationBell } = await import('../../src/components/common/NotificationBell');
const { ThemeProvider } = await import('../../src/plataforma/ThemeContext');
const { useStaffStore } = await import('@nucleo/store/staffStore');

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); falla.clear(); useStaffStore.setState({ notifications: [], notificationsError: null }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const abrir = async () => {
    render(<ThemeProvider><MemoryRouter><NotificationBell /></MemoryRouter></ThemeProvider>);
    await useStaffStore.getState().fetchNotifications();
    fireEvent.click(screen.getAllByRole('button')[0]);
};

it('sin leer no dice «Todo al día» y deja volver a intentar', async () => {
    falla.add('notifications');
    await abrir();
    await screen.findByText('No se pudieron leer tus notificaciones');
    expect(screen.queryByText('Todo al día')).toBeNull();
    falla.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    await waitFor(() => expect(screen.getByText('Todo al día')).toBeTruthy());
});

it('leídas y sin ninguna, dice «Todo al día»', async () => {
    await abrir();
    expect(await screen.findByText('Todo al día')).toBeTruthy();
});
