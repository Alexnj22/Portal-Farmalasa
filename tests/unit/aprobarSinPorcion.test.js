// Aprobar una solicitud anota el evento en el expediente, y esa acción se baja
// aparte. Si no baja, no se aprueba: antes quedaba aprobada y sin evento, y el
// error se iba a la consola (Revisión, 2026-12-26).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const datos = vi.hoisted(() => ({
    resolverApprovalRequest: vi.fn(async () => ({ error: null, count: 1 })),
}));
vi.mock('@nucleo/data/requests', async (orig) => ({ ...(await orig()), ...datos }));
vi.mock('@nucleo/utils/notify', async (orig) => ({ ...(await orig()), notifyEmployees: vi.fn(async () => {}) }));

import { createRequestsSlice } from '@nucleo/store/slices/requestsAcciones';
import { porcionDiferida } from '@nucleo/store/porcionesDiferidas';
import { YA_AVISADO } from '@nucleo/store/slices/requestsSlice';
import { useToastStore } from '@nucleo/store/toastStore';

const armar = (cargar) => {
    let estado = { appendAuditLog: async () => {} };
    const set = (p) => { estado = { ...estado, ...(typeof p === 'function' ? p(estado) : p) }; };
    const get = () => estado;
    set(createRequestsSlice(set, get));
    set(porcionDiferida(cargar, {}, ['registerEmployeeEvent'])(set, get));
    return get;
};
const incapacidad = { id: 1, type: 'DISABILITY', status: 'PENDING', current_level: 1, approver_id: 'jefe', employee_id: 'e1', employee: { id: 'e1', name: 'Ana', branch_id: 4 }, metadata: {} };

describe('aprobar cuando lo del expediente no baja', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it.each([['una incapacidad', incapacidad, 'jefe']])(
        '%s: no escribe nada, lo dice, y al reintentar se aprueba con su evento', async (_, req, quien) => {
            const evento = vi.fn(async () => 'ev');
            let intento = 0;
            const get = armar(async () => {
                intento += 1;
                if (intento === 1) throw new TypeError('Failed to fetch dynamically imported module: x');
                return () => ({ registerEmployeeEvent: evento });
            });
            expect(await get().approveRequest(req.id, quien, '', req)).toBe(YA_AVISADO);
            expect(datos.resolverApprovalRequest).not.toHaveBeenCalled();
            const t = useToastStore.getState();
            expect([t.title, t.type]).toEqual(['No se pudo aprobar', 'error']);
            expect(t.message).not.toMatch(/fetch|module/i);

            await get().approveRequest(req.id, quien, '', req);
            expect(datos.resolverApprovalRequest).toHaveBeenCalledTimes(1);
            expect(evento).toHaveBeenCalledTimes(1);
        });
});

describe('una sola aprobación, de Talento Humano', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it.each(['VACATION', 'PERMIT', 'DISABILITY', 'ADVANCE', 'CERTIFICATE', 'OVERTIME'])('%s queda aprobada a la primera', async (type) => {
        const get = armar(async () => () => ({ registerEmployeeEvent: vi.fn(async () => 'ev') }));
        expect(await get().approveRequest(1, 'th', '', { ...incapacidad, type })).toBe(true);
        expect(datos.resolverApprovalRequest).toHaveBeenCalledTimes(1);
        expect(datos.resolverApprovalRequest.mock.calls[0][1]).toMatchObject({ status: 'APPROVED', approver_id: 'th' });
    });

    it('si la base dice que le toca a otra persona, se muestra', async () => {
        const get = armar(async () => () => ({ registerEmployeeEvent: vi.fn(async () => 'ev') }));
        datos.resolverApprovalRequest.mockResolvedValueOnce({ error: { code: 'P0001', message: 'Esta solicitud la resuelve Marta Ruiz.' } });
        expect(await get().approveRequest(1, 'admin', '', { ...incapacidad, type: 'VACATION' })).toBe(YA_AVISADO);
        expect(useToastStore.getState().message).toContain('Marta Ruiz');
    });
});
