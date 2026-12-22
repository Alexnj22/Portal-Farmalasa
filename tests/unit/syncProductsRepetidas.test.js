// @vitest-environment node
// Con la caja sin contestar las fichas, la copia del catálogo igual guarda los
// precios y su bitácora, y responde.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const pasos = [];
const { cliente } = vi.hoisted(() => ({ cliente: { actual: null } }));
vi.mock('npm:@supabase/supabase-js@2', () => ({ createClient: () => cliente.actual }));
vi.mock('../../supabase/functions/_shared/security.ts', () => ({ getCorsHeaders: () => ({}), requireInvokeSecret: () => true }));
vi.mock('../../supabase/functions/_shared/erp-dte.ts', () => ({ login: async () => 'c', BASE: 'x', pedir: async () => '' }));
vi.mock('../../supabase/functions/_shared/erp-regulado.ts', async (orig) => ({
    ...(await orig()), leerFichaDe: () => { pasos.push('ficha'); return new Promise(() => {}); },
}));

function base() {
    const tabla = (t) => {
        const q = new Proxy({}, {
            get: (_o, m) => {
                if (m === 'then') return (ok) => ok({ data: [], error: null, count: 0 });
                if (m === 'insert') return () => { pasos.push(t); return q; };
                return () => q;
            },
        });
        return q;
    };
    return { from: tabla, rpc: async (n) => { pasos.push(n); return { data: null, error: null }; } };
}

beforeEach(() => { pasos.length = 0; vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('los precios quedan guardados aunque ninguna ficha conteste', async () => {
    let atender;
    vi.stubGlobal('Deno', { serve: (f) => { atender = f; }, env: { get: () => '{"username":"u","password":"p"}' } });
    const pres = { id_presentacion: 194, factor: 24, activo: true, lista_precios: [] };
    const productos = [{ id: 1337, nombre: 'PANADOL', activo: true, presentaciones: [pres, pres] }];
    vi.stubGlobal('fetch', async (u) => (String(u).includes('login')
        ? new Response('', { headers: { 'set-cookie': 'a=b' } }) : Response.json({ productos })));
    cliente.actual = base();
    await import('../../supabase/functions/sync-products/index.ts');
    const r = atender(new Request('https://x/sync-products', { method: 'POST' }));
    await vi.advanceTimersByTimeAsync(20_000);
    const cuerpo = await (await r).json();
    expect(cuerpo.success).toBe(true);
    expect(cuerpo.repetidas).toMatchObject({ sospechosas: 1, revisadas: 0, fallidas: 1 });
    expect(pasos.indexOf('upsert_product_precios_batch')).toBeGreaterThan(-1);
    expect(pasos.indexOf('products_sync_log')).toBeGreaterThan(pasos.indexOf('upsert_product_precios_batch'));
    expect(pasos.indexOf('ficha')).toBeGreaterThan(pasos.indexOf('products_sync_log'));
});
