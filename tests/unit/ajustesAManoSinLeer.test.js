// Si no se leen los ajustes a mano, Mín/Máx no carga la lista: sin ellos,
// «Publicar» decía que no había ninguno puesto por una persona.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const falla = new Set();
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA' }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { useMinMaxData } = await import('@nucleo/hooks/useMinMaxData');

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); falla.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('sin los ajustes a mano queda como no cargado', async () => {
    falla.add('product_stock_params');
    const { result } = renderHook(() => useMinMaxData({ searchTerm: '', lockedErpId: 1 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.noCargo).toBe(true);
});

it('leídos y sin ninguno, carga', async () => {
    const { result } = renderHook(() => useMinMaxData({ searchTerm: '', lockedErpId: 1 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.noCargo).toBe(false);
});
