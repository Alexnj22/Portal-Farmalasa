import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { conPlazoAlCerrar, PLAZO_CIERRE_MS } from '@nucleo/utils/plazoDelCierre.js';

const SALIR = 'https://x.supabase.co/auth/v1/logout?scope=local';
// Un servidor que nunca contesta, pero respeta el corte como `fetch`.
const colgado = vi.fn((_u, o) => new Promise((_, no) => {
    const fin = () => no(new DOMException('cortada', 'AbortError'));
    if (o?.signal?.aborted) fin(); else o?.signal?.addEventListener('abort', fin);
}));

describe('el plazo de la petición que cierra la sesión', () => {
    beforeEach(() => { vi.useFakeTimers(); colgado.mockClear(); });
    afterEach(() => vi.useRealTimers());

    it('corta un cierre colgado al cumplirse el plazo, y no antes', async () => {
        let fin = null;
        conPlazoAlCerrar(colgado)(SALIR).catch(e => { fin = e.name; });
        await vi.advanceTimersByTimeAsync(PLAZO_CIERRE_MS - 1);
        expect(fin).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        expect(fin).toBe('AbortError');
    });
    it('las demás peticiones pasan intactas, sin plazo', async () => {
        const opciones = { method: 'POST' };
        conPlazoAlCerrar(colgado)('https://x.supabase.co/auth/v1/token?grant_type=password', opciones);
        expect(colgado.mock.calls[0][1]).toBe(opciones);
        await vi.advanceTimersByTimeAsync(PLAZO_CIERRE_MS * 10);
    });
    it('conserva el corte que ya traía la petición', async () => {
        const suya = new AbortController();
        const p = conPlazoAlCerrar(colgado)(SALIR, { signal: suya.signal });
        suya.abort();
        await expect(p).rejects.toThrow('cortada');
        const yaCortada = conPlazoAlCerrar(colgado)(SALIR, { signal: suya.signal });
        await expect(yaCortada).rejects.toThrow('cortada');
    });
    it('si contesta a tiempo, devuelve la respuesta y no deja reloj vivo', async () => {
        const r = new Response(null, { status: 204 });
        expect(await conPlazoAlCerrar(async () => r)(SALIR)).toBe(r);
        expect(vi.getTimerCount()).toBe(0);
    });
});

// Con supabase-js real: la espera de quien entra es la fila de `getSession()`.
it('con el cierre colgado, getSession se libera al plazo y la sesión sigue guardada', async () => {
    const caja = new Map();
    const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const token = `${b64({ alg: 'HS256' })}.${b64({ sub: 'a', exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
    const clave = 'sb-x-auth-token';
    caja.set(clave, JSON.stringify({ access_token: token, refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user: { id: 'a' } }));
    const sb = createClient('https://x.supabase.co', 'k', {
        auth: { autoRefreshToken: false, storage: { getItem: k => caja.get(k) ?? null, setItem: (k, v) => { caja.set(k, v); }, removeItem: k => { caja.delete(k); } } },
        global: { fetch: conPlazoAlCerrar(colgado, 60) },
    });
    await sb.auth.getSession();
    const t0 = Date.now();
    const cierre = sb.auth.signOut({ scope: 'local' });
    await new Promise(r => setTimeout(r, 5));
    const { data } = await sb.auth.getSession();
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(data.session?.user.id).toBe('a');
    expect((await cierre).error).toBeTruthy();
    expect(caja.has(clave)).toBe(true);
});
