import { beforeEach, describe, expect, it, vi } from 'vitest';

// La anulación que se aplica sola tiene que llegarle a la función con
// `sin_autorizacion: true`: sin él cae en la guarda de permiso de aprobar (403),
// se cancela y se pide por el camino normal. Pasó en producción el 2026-12-10.
const invoke = vi.fn();
const rpc = vi.fn();
const insert = vi.fn();

vi.mock('@nucleo/supabaseClient', () => ({
    supabase: {
        functions: { invoke: (...a) => invoke(...a) },
        rpc: (...a) => rpc(...a),
        from: () => ({ insert: (fila) => { insert(fila); return { select: () => ({ single: async () => ({ data: { id: 'sol-1' }, error: null }) }) }; } }),
    },
}));
vi.mock('@nucleo/data/audit', () => ({ conBitacora: (q) => q, anotar: vi.fn() }));

import { aplicarSolicitudEnErp, pedirOAplicarSolicitudDeFacturacion } from '@nucleo/data/requests';

const payload = {
    type: 'ANNULMENT_REQUEST', employee_id: 'yo', approver_id: 'sup', status: 'PENDING',
    metadata: { invoice_id: 1, correlativo: '0000074166', total: 41.95 },
};

describe('anulación sin autorización', () => {
    beforeEach(() => { invoke.mockReset(); rpc.mockReset(); insert.mockReset(); });

    it('si el juez dice sola, la función recibe sin_autorizacion: true', async () => {
        rpc.mockResolvedValue({ data: { sola: true }, error: null });
        invoke.mockResolvedValue({ data: { ok: true, aplicado: true }, error: null });
        const r = await pedirOAplicarSolicitudDeFacturacion(payload);
        expect(r).toMatchObject({ aplicada: true });
        expect(invoke).toHaveBeenCalledTimes(1);
        expect(invoke.mock.calls[0][1].body).toMatchObject({ request_id: 'sol-1', sin_autorizacion: true });
        expect(insert.mock.calls[0][0]).toMatchObject({ approver_id: 'yo', metadata: { aplicada_sola: true } });
    });

    it('el supervisor que aprueba NO manda sin_autorizacion', async () => {
        invoke.mockResolvedValue({ data: { ok: true }, error: null });
        await aplicarSolicitudEnErp('sol-2', 'ok');
        expect(invoke.mock.calls[0][1].body).not.toHaveProperty('sin_autorizacion');
    });
});
