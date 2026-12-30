// La función ENTERA de créditos con una base y una caja de mentira: nada sale a
// la red. Los datos son inventados.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import * as supabaseJs from '@supabase/supabase-js';

// Se transpila a mano, con todo lo que importa: Vite no resuelve los `jsr:` ni
// los `npm:` de Deno.
const cargados = new Map();
function cargar(ruta, Deno) {
    if (cargados.has(ruta)) return cargados.get(ruta);
    const exports = {}; cargados.set(ruta, exports);
    const js = ts.transpileModule(readFileSync(ruta, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const pedir = (m) => (/^(jsr|npm):@supabase\/supabase-js/.test(m) ? supabaseJs : cargar(join(dirname(ruta), m), Deno));
    new Function('require', 'exports', 'Deno', js)(pedir, exports, Deno);
    return exports;
}

const YO = '11111111-1111-1111-1111-111111111111', OTRA = '22222222-2222-2222-2222-222222222222';
const SU = 90, OTRO_CARGO = 91, SALA = 501;
const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '');
const TOKEN = `${b64({ alg: 'x' })}.${b64({ role: 'authenticated', sub: YO })}.x`;
const VARIABLES = {
    SUPABASE_URL: 'http://base.test', SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 's', ERP_BASE_URL: 'http://caja.test',
    ERP_BRANCH_MAP: JSON.stringify([{ branchId: SALA, erpId: 51, username: 'u', password: 'p' }]),
    ERP_CORTES_CREDS: JSON.stringify({ username: 'u', password: 'p' }),
};

let c, orden, nota, sol, abonos, reclamo, handler;
const J = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
const rompe = () => J({ message: 'fallo de prueba', code: 'XX000' }, 500);

const redDeMentira = async (inp, init = {}) => {
    const u = new URL(typeof inp === 'string' ? inp : inp.url ?? String(inp));
    const m = (init.method ?? inp.method ?? 'GET').toUpperCase();
    const h = new Headers(init.headers ?? inp.headers);
    const cuerpo = String(init.body ?? '');
    if (!u.host.startsWith('base.test')) {            // la caja
        if (/login/.test(u.pathname)) return new Response('', { headers: { 'set-cookie': 's=1; path=/' } });
        if (/cambio_sesion/.test(u.pathname)) return J({ success: true });
        if (/abono_credito/.test(u.pathname) && m === 'GET') {
            orden.push('caja:leer');
            return new Response(`<tbody id='appas'>${abonos.map((a) => `<tr><td>30-12-2026</td><td>9:03</td><td>Efectivo</td><td></td><td>$${a.monto}</td><td><a id='${a.id}'></a></td></tr>`).join('')}</tbody>`);
        }
        if (/abono_credito/.test(u.pathname)) {
            const p = new URLSearchParams(cuerpo); orden.push(`caja:${p.get('process')}`);
            if (p.get('process') === 'quitar') abonos = abonos.filter((a) => a.id !== p.get('id_abono'));
            return J({ typeinfo: 'Success' });
        }
        return J({ data: [], aaData: [] });
    }
    const p = u.pathname;
    if (p === '/auth/v1/user') return J({ id: YO, aud: 'authenticated', role: 'authenticated' });
    if (p.startsWith('/rest/v1/rpc/')) {
        const f = p.slice(13);
        if (f === 'cargo_de_apoyo_vigente') return c.fallaApoyo ? rompe() : J(c.apoyo ?? null);
        if (f === 'sala_de_apoyo_vigente') return J(null);
        if (f === 'creditos_cobro_tomar') { orden.push('reclamo'); reclamo = 'en_curso'; return J({ tomado: true, retomado: !!c.retomado }); }
        if (f === 'sucursales_del_servidor') return J({ ventas: [SALA], existencia: [] });
        return J(null);
    }
    const t = p.replace('/rest/v1/', ''), sel = u.searchParams.get('select') ?? '';
    const uno = (o) => (h.get('accept') ?? '').includes('pgrst.object') ? (o ? J(o) : J({ code: 'PGRST116', message: '0 rows', details: 'The result contains 0 rows' }, 406)) : J(o ? [o] : []);
    if (m === 'GET') {
        if (t === 'employees') {
            if (sel === 'role_id' && c.fallaFicha) return rompe();
            if (sel === 'role_id' && c.sinFicha) return uno(null);
            return uno({ id: YO, status: 'ACTIVO', code: '1', name: 'Prueba', role_id: c.cargo, secondary_role_id: c.secundario ?? null, branch_id: c.sala ?? SALA });
        }
        if (t === 'roles') {
            if (c.fallaCargo) return rompe();
            if (c.sinCargo) return uno(null);
            return uno({ is_su: c.isSu ?? (u.searchParams.get('id') === `eq.${SU}`) });
        }
        if (t === 'role_permissions') {
            const aprobar = u.searchParams.get('module_key') === 'eq.requests_cuentas_por_cobrar';
            return J([{ can_view: true, can_edit: false, can_approve: aprobar ? c.aprueba ?? true : false, scope: c.scope ?? 'ALL' }]);
        }
        if (t === 'approval_requests') return uno(sol);
        return uno(null);
    }
    if (t === 'audit_logs') {
        if (c.fallaNota) return rompe();
        orden.push('nota'); nota = JSON.parse(cuerpo); return new Response(null, { status: 201 });
    }
    if (t === 'creditos_cobro_envios') { reclamo = m === 'DELETE' ? 'suelto' : 'hecho'; return new Response(null, { status: 204 }); }
    if (t === 'approval_requests' && m === 'PATCH') { orden.push('solicitud:cerrada'); sol = { ...sol, ...JSON.parse(cuerpo) }; }
    return new Response(null, { status: 204 });
};

async function pedir(conf = {}) {
    c = { cargo: SU, pidio: YO, accion: 'aplicar_correccion', tipo: 'ABONO_CREDITO_CHANGE', ...conf };
    orden = []; nota = null; reclamo = 'nada'; abonos = [{ id: '900', monto: '1.00' }];
    sol = {
        id: 's1', type: c.tipo, status: 'PENDING', employee_id: c.pidio, note: 'Se cobró de más',
        metadata: { branch_id: SALA, credito_erp: '500', abono_erp: '900', que: 'ANULAR', monto_actual: 1, monto_nuevo: null, forma_actual: 'Efectivo', cliente: 'Cliente de prueba' },
    };
    const r = await handler(new Request('http://f.test/', {
        method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ accion: c.accion, solicitud: 's1', decisiones: [{ credito: '500', decision: 'APROBAR' }] }),
    }));
    return { estado: r.status, ...(await r.json()) };
}
const nadaCambio = () => {
    expect(orden.filter((o) => /quitar|abonar/.test(o))).toEqual([]);
    expect(abonos).toHaveLength(1);
    expect(sol.status).toBe('PENDING');
};

describe('creditos-erp: decidir la corrección de un abono', () => {
    beforeAll(() => {
        ['error', 'warn'].forEach((m) => vi.spyOn(console, m).mockImplementation(() => {}));
        vi.stubGlobal('fetch', redDeMentira);
        cargar('supabase/functions/creditos-erp/index.ts', { env: { get: (k) => VARIABLES[k] }, serve: (f) => { handler = f; } });
    });
    afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it('propia y con el cargo: se anota antes de tocar la caja y se aplica una vez', async () => {
        expect(await pedir()).toMatchObject({ estado: 200, ok: true });
        expect(orden.slice(0, 3)).toEqual(['reclamo', 'nota', 'caja:leer']);
        expect(orden.filter((o) => o === 'caja:quitar')).toHaveLength(1);
        expect(nota).toMatchObject({ user_id: YO, target_id: 's1', branch_id: SALA, details: { propia: true, monto: 1, credito: '500', motivo: 'Se cobró de más' } });
        expect([abonos.length, sol.status, reclamo]).toEqual([0, 'APPROVED', 'hecho']);
    });

    it.each([
        ['otro cargo', { cargo: OTRO_CARGO }, 403],
        ['el cargo es sólo el secundario', { cargo: OTRO_CARGO, secundario: SU }, 403],
        ['hoy cubre otro cargo', { apoyo: 5 }, 403],
        ['no se lee la ficha', { fallaFicha: true }, 503],
        ['no se lee el apoyo', { fallaApoyo: true }, 503],
        ['no se lee el cargo', { fallaCargo: true }, 503],
        ['la ficha viene vacía', { sinFicha: true }, 403],
        ['el cargo viene vacío', { sinCargo: true }, 403],
        ['el dato no es un booleano', { isSu: 'true' }, 403],
        ['sin permiso de aprobar', { aprueba: false }, 403],
        ['alcance de otra sucursal', { scope: 'BRANCH', sala: 502 }, 403],
        ['un cobro por confirmar', { accion: 'resolver_otro', tipo: 'ABONO_APROBACION' }, 403],
    ])('propia, no pasa: %s', async (_, conf, estado) => {
        expect(await pedir(conf)).toMatchObject({ estado, ok: false });
        expect([nota, reclamo]).toEqual([null, 'nada']);
        nadaCambio();
    });

    it('sin poder anotarlo no se aplica, y el reclamo se suelta', async () => {
        expect((await pedir({ fallaNota: true })).estado).toBe(503);
        expect(reclamo).toBe('suelto');
        nadaCambio();
    });
    it('retomada y sin poder anotarlo, no afirma que no se aplicó nada', async () => {
        const r = await pedir({ fallaNota: true, retomado: true });
        expect(r.estado).toBe(503);
        expect(r.error).toContain('revisa el abono antes de intentar otra vez');
        expect(reclamo).toBe('en_curso');
        nadaCambio();
    });
    it('retomada, lo dice la nota', async () => {
        expect((await pedir({ retomado: true })).estado).toBe(200);
        expect(nota.details.retomado).toBe(true);
    });
    it.each([SU, OTRO_CARGO])('la que pidió otra persona se aplica igual y sin nota (cargo %s)', async (cargo) => {
        expect(await pedir({ pidio: OTRA, cargo })).toMatchObject({ estado: 200, ok: true });
        expect([nota, abonos.length, sol.status]).toEqual([null, 0, 'APPROVED']);
    });
});
