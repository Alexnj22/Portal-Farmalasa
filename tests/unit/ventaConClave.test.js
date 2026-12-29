// Crear una preventa desde la pantalla: la unión de las claves, la que quedó sin
// confirmar y el permiso de la sucursal.
import { describe, expect, it, vi } from 'vitest';
import { crearUnaVez } from '../../supabase/functions/_shared/ventaConClave.ts';

const responder = (b, s = 200) => new Response(JSON.stringify(b?.ok === false && !b.codigo ? { ...b, codigo: 'FALLO' } : b), { status: s });
const A = 'clave-anterior-a'; const N = 'clave-nueva-0001';

// `preventas`: la 7 quedó sin confirmar hace rato y sin lista para buscarla.
function armar({ puede = true } = {}) {
    const claves = new Map();
    const fila = { id: 7, branch_id: 28, estado: 'fallida', externo_id: null, updated_at: '2026-01-01T00:00:00Z', destino: { sin_confirmar: { antes: null } } };
    const admin = {
        rpc: vi.fn(async (fn, p) => {
            if (fn === 'preventa_puede') return { data: puede, error: null };
            const e = claves.get(p.p_clave);
            if (fn === 'envio_terminar') { Object.assign(e, { listo: true, codigo_http: p.p_codigo, respuesta: p.p_respuesta }); return { error: null }; }
            if (e) return { data: { nuevo: false, segundos: 10, ...e }, error: null };
            claves.set(p.p_clave, { listo: false });
            return { data: { nuevo: true }, error: null };
        }),
        from: () => {
            let cambio = null;
            const q = { select: () => q, eq: () => q, in: () => q, is: () => q, update: (c) => { cambio = c; return q; },
                maybeSingle: async () => ({ data: { ...fila }, error: null }),
                then: (ok) => { const libre = !fila.destino.repetida; if (libre) Object.assign(fila, cambio); return Promise.resolve({ data: libre ? [{ id: 7 }] : [], error: null }).then(ok); } };
            return q;
        },
    };
    const crear = vi.fn(async () => responder({ ok: true, preventa: { id: 20 } }));
    const anotar = vi.fn(async () => {});
    const enviar = async (body) => (await crearUnaVez({ admin, empleado: 'ana', body: { branch_id: 28, clave_envio: N, ...body }, responder,
        entrar: async () => { throw new Error('sin caja'); }, crear, sinPermiso: 'No puedes.', anotar })).json();
    return { claves, fila, crear, anotar, enviar };
}

describe('crearUnaVez', () => {
    it('sin nada pendiente: la crea', async () => {
        const c = armar();
        expect(await c.enviar({})).toMatchObject({ ok: true });
        expect(c.crear).toHaveBeenCalledTimes(1);
    });
    it('la anterior todavía se está enviando: espera, y no manda a vaciar la venta', async () => {
        const c = armar(); c.claves.set(A, { listo: false, segundos: 10 });
        const r = await c.enviar({ claves_antes: [A] });
        expect(r.codigo).toBe('NO_SE_SABE');
        expect(r.error).toMatch(/todavía se está enviando/);
        expect(r.error).not.toMatch(/vacía/);
        expect(c.crear).not.toHaveBeenCalled();
    });
    it('la anterior se cayó sin decir nada: la busca la persona', async () => {
        const c = armar(); c.claves.set(A, { listo: false, segundos: 500 });
        expect(await c.enviar({ claves_antes: [A] })).toMatchObject({ codigo: 'REVISAR', error: expect.stringMatching(/vacía/) });
        expect(c.crear).not.toHaveBeenCalled();
    });
    it('la anterior sí llegó: dice cuál, y cómo hacer otra', async () => {
        const c = armar(); c.claves.set(A, { listo: true, respuesta: { ok: true, preventa: { id: 7 }, referencia: '123' } });
        expect(await c.enviar({ claves_antes: [A] })).toMatchObject({ codigo: 'LLEGO', preventa_id: 7, error: 'Esa venta sí llegó a caja: #123. Para hacer otra, vacía la venta.' });
        expect(c.crear).not.toHaveBeenCalled();
    });
    it('la anterior nunca llegó, o falló y se sabe: sale la nueva', async () => {
        const c = armar(); c.claves.set(A, { listo: true, respuesta: { ok: false, codigo: 'FALLO' } });
        expect(await c.enviar({ claves_antes: ['clave-que-no-llego', A] })).toMatchObject({ ok: true });
        expect(c.crear).toHaveBeenCalledTimes(1);
    });
    it('la anterior quedó sin confirmar: pregunta, y sólo sale otra con el «sí» para ésa', async () => {
        const c = armar(); c.claves.set(A, { listo: true, respuesta: { ok: false, codigo: 'NO_SE_SABE', preventa_id: 7 } });
        expect(await c.enviar({ claves_antes: [A] })).toMatchObject({ codigo: 'REVISAR', preventa_id: 7, se_puede_repetir: true });
        expect(await c.enviar({ clave_envio: 'clave-nueva-0002', repite_de: 99, no_esta_en_caja: true, claves_antes: [A] })).toMatchObject({ codigo: 'REVISAR' });
        expect(c.crear).not.toHaveBeenCalled();
        expect(await c.enviar({ clave_envio: 'clave-nueva-0003', repite_de: 7, no_esta_en_caja: true })).toMatchObject({ ok: true });
        expect(c.crear).toHaveBeenCalledTimes(1);
        expect(c.anotar).toHaveBeenCalledWith(7, expect.objectContaining({ preventa_sin_confirmar: 7, preventa_nueva: 20 }));
    });
    it('sin permiso en esa sucursal, o de otra: no', async () => {
        const c = armar({ puede: false });
        expect(await c.enviar({ repite_de: 7, no_esta_en_caja: true })).toMatchObject({ codigo: 'FALLO', error: 'No puedes.' });
        expect(await armar().enviar({ branch_id: 4, repite_de: 7, no_esta_en_caja: true })).toMatchObject({ error: 'No puedes.' });
        expect(c.crear).not.toHaveBeenCalled();
    });
});
