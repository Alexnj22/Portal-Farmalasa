// Si no se leen los ajustes a mano, Mín/Máx no carga la lista: sin ellos,
// «Publicar» decía que no había ninguno puesto por una persona.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

const falla = new Set();
let paginas = null; // qué contesta cada página de `product_stock_params`
const consulta = (nombre) => {
    let desde = 0;
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'range' ? (a) => { desde = a; return q; } : k === 'then'
        ? (ok, mal) => Promise.resolve(paginas && nombre === 'product_stock_params' ? paginas(desde / 1000) : falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA' }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { fetchAjustesManuales } = await import('@nucleo/data/stockParams');
const { useMinMaxData } = await import('@nucleo/hooks/useMinMaxData');

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); falla.clear(); paginas = null; });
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

it('si se cae la segunda página no devuelve una lista corta', async () => {
    const mil = Array.from({ length: 1000 }, (_, i) => ({ erp_product_id: i }));
    paginas = (n) => (n === 0 ? { data: mil, error: null } : { data: null, error: { message: 'Failed to fetch' } });
    expect((await fetchAjustesManuales(6)).data).toBeNull();
    paginas = (n) => ({ data: n === 0 ? mil : [{ erp_product_id: 5000 }], error: null });
    expect((await fetchAjustesManuales(6)).data).toHaveLength(1001);
});
