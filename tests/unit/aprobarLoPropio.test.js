import { describe, expect, it, vi } from 'vitest';
import { anotarAprobacionPropia, frenoDeLoPropio } from '../../supabase/functions/_shared/aprobarLoPropio.ts';

/** Una base de mentira: `tablas` contesta cada lectura, `rpc` el cargo de apoyo. */
const base = (tablas, apoyo = { data: null, error: null }) => ({
    from: (t) => {
        const q = { select: () => q, eq: () => q, maybeSingle: async () => tablas[t], insert: async () => tablas[t] };
        return q;
    },
    rpc: async () => apoyo,
});
const ok = (data) => ({ data, error: null });
const roto = { data: null, error: { message: 'x' } };

describe('decidir lo propio', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    it('lo de otra persona no consulta nada', async () => {
        expect(await frenoDeLoPropio({}, 'a', 'b')).toBeNull();
    });
    it('lo propio, sólo con el cargo que lo permite', async () => {
        expect(await frenoDeLoPropio(base({ employees: ok({ role_id: 1 }), roles: ok({ is_su: true }) }), 'a', 'a')).toBeNull();
        for (const cargo of [ok({ is_su: false }), ok({ is_su: 'true' }), ok(null)]) {
            expect((await frenoDeLoPropio(base({ employees: ok({ role_id: 1 }), roles: cargo }), 'a', 'a')).status).toBe(403);
        }
        expect((await frenoDeLoPropio(base({ employees: ok(null), roles: ok({ is_su: true }) }), 'a', 'a')).status).toBe(403);
    });
    it('si algo no se puede leer, no se permite', async () => {
        const bien = { employees: ok({ role_id: 1 }), roles: ok({ is_su: true }) };
        expect((await frenoDeLoPropio(base({ ...bien, employees: roto }), 'a', 'a')).status).toBe(503);
        expect((await frenoDeLoPropio(base({ ...bien, roles: roto }), 'a', 'a')).status).toBe(503);
        expect((await frenoDeLoPropio(base(bien, roto), 'a', 'a')).status).toBe(503);
    });
    it('avisa cuando no se pudo anotar', async () => {
        const a = { quien: { id: 'a' }, solicitud: 's', sala: 1, motivo: 'm', meta: {} };
        expect(await anotarAprobacionPropia(base({ audit_logs: { error: null } }), a)).toBe(true);
        expect(await anotarAprobacionPropia(base({ audit_logs: roto }), a)).toBe(false);
    });
});
