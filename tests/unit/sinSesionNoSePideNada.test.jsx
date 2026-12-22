// @vitest-environment jsdom
//
// Sin sesión, el portal no pide nada (2026-12-22). Se monta el AuthProvider de
// verdad con un supabase simulado que anota cada petición y si había sesión.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
    sesion: null, error: null, oyente: null, pedidos: [], perfil: null, getSession: null,
}));

vi.mock('@nucleo/supabaseClient', () => {
    const anota = (que) => { h.pedidos.push({ que, conSesion: Boolean(h.sesion) }); };
    const consulta = (que) => {
        const q = new Proxy({}, { get: (_, k) => (k === 'then'
            ? (ok, mal) => { anota(que); return Promise.resolve({ data: [], error: null }).then(ok, mal); }
            : () => q) });
        return q;
    };
    const canal = { on: () => canal, subscribe: () => canal };
    return {
        AUTH_STORAGE_KEY: 'sb-x-auth-token',
        supabase: {
            auth: {
                getSession: () => h.getSession(),
                getUser: async () => ({ data: {}, error: null }),
                signOut: async () => { h.sesion = null; return {}; },
                onAuthStateChange: (fn) => { h.oyente = fn; return { data: { subscription: { unsubscribe() {} } } }; },
            },
            from: consulta, rpc: consulta, channel: () => canal, removeChannel() {},
            functions: { invoke: (n) => { anota(n); return h.perfil; } },
            storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) },
        },
    };
});

const { AuthProvider, useAuth } = await import('@nucleo/context/AuthContext.jsx');
const { fetchKioskAuthCode } = await import('@nucleo/data/kioskAuth.js');

const YO = { id: 'e1', name: 'ANA', roleId: 3, role: 'Jefe' };
const guardar = (venceEnS) => {
    localStorage.setItem('sb-x-auth-token', JSON.stringify({ access_token: 'a.b.c', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + venceEnS }));
};
const Quien = () => { const a = useAuth(); return <p>{a.loading ? 'cargando' : (a.user?.name ?? 'nadie')}</p>; };
const montar = async () => { await act(async () => { render(<AuthProvider><Quien /></AuthProvider>); }); };
const sinSesion = () => h.pedidos.filter((p) => !p.conSesion).map((p) => p.que);
let LS_USER, LS_LAST;

beforeEach(async () => {
    localStorage.clear();
    const fuente = (await import('node:fs')).readFileSync('src/context/AuthContext.jsx', 'utf8');
    LS_USER = /LS_USER\s*=\s*['"]([^'"]+)/.exec(fuente)[1];
    LS_LAST = /LS_LAST\s*=\s*['"]([^'"]+)/.exec(fuente)[1];
    Object.assign(h, { sesion: null, error: null, oyente: null, pedidos: [], perfil: Promise.resolve({ data: { ok: false } }) });
    h.getSession = async () => ({ data: { session: h.sesion }, error: h.error });
    localStorage.setItem(LS_USER, JSON.stringify(YO));
    localStorage.setItem(LS_LAST, String(Date.now()));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('sin sesión no se pide nada', () => {
    it('recarga con el token vencido y la renovación negada: nadie adentro y cero peticiones', async () => {
        guardar(-60);
        await montar();
        expect(screen.getByText('nadie')).toBeTruthy();
        expect(h.pedidos).toEqual([]);
        expect(localStorage.getItem(LS_USER)).toBeNull();
    });

    it('persona en el caché y ninguna sesión guardada: igual', async () => {
        await montar();
        expect(screen.getByText('nadie')).toBeTruthy();
        expect(h.pedidos).toEqual([]);
    });

    it('token vencido que SÍ se renueva: entra, y todo sale con sesión', async () => {
        guardar(-60);
        h.getSession = async () => { h.sesion = { access_token: 'nuevo' }; return { data: { session: h.sesion }, error: null }; };
        await montar();
        expect(screen.getByText('ANA')).toBeTruthy();
        expect(h.pedidos.length).toBeGreaterThan(0);
        expect(sinSesion()).toEqual([]);
    });

    it('token vencido y sin internet: no se echa a nadie', async () => {
        guardar(-60);
        h.error = { name: 'AuthRetryableFetchError', message: 'Failed to fetch' };
        await montar();
        expect(screen.getByText('ANA')).toBeTruthy();
    });

    it('token vigente: entra en el acto, sin esperar a nadie', async () => {
        guardar(3600);
        h.getSession = () => new Promise(() => {});
        await montar();
        expect(screen.getByText('ANA')).toBeTruthy();
    });

    it('cerrar mientras el perfil venía en camino no vuelve a poner a la persona adentro', async () => {
        guardar(3600);
        h.sesion = { access_token: 'a.b.c', user: { id: 'u1', email: 'x@staff.local' } };
        let llega; h.perfil = new Promise((r) => { llega = r; });
        await montar();
        await act(async () => { h.oyente('INITIAL_SESSION', h.sesion); await new Promise((r) => setTimeout(r, 5)); });
        expect(h.pedidos.some((p) => p.que === 'ensure_user_by_code')).toBe(true);
        h.pedidos = [];
        await act(async () => { h.sesion = null; h.oyente('SIGNED_OUT', null); });
        await act(async () => { llega({ data: { ok: true, user: YO } }); await new Promise((r) => setTimeout(r, 20)); });
        expect(screen.getByText('nadie')).toBeTruthy();
        expect(localStorage.getItem(LS_USER)).toBeNull();
        expect(h.pedidos).toEqual([]);
    });

    it('el código del kiosco no sale a la red con la sesión vencida', async () => {
        expect((await fetchKioskAuthCode()).data).toBeNull();
        expect(h.pedidos).toEqual([]);
        h.sesion = { access_token: 'x' };
        await fetchKioskAuthCode();
        expect(h.pedidos).toEqual([{ que: 'get_kiosk_auth_code', conSesion: true }]);
    });
});
