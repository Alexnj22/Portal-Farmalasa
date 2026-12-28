// Vacaciones, permisos, incapacidades, anticipos, constancias y horas extra: una sola
// aprobación, de Talento Humano o de quien la suple. A quién le toca lo dice la base.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const base = vi.hoisted(() => ({ rpc: vi.fn(), fila: null }));
vi.mock('@nucleo/supabaseClient', () => ({
    supabase: {
        rpc: base.rpc,
        from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: base.fila, error: null }) }) }) }),
    },
}));

const { fetchApprovalRequestById } = await import('@nucleo/data/requests');
const { aQuienLeToca, puedeDecidirSolicitud, reglasDeBandeja } = await import('@nucleo/utils/bandejaDeSolicitudes');

const ADMIN = 'admin';
const pide = (extra) => ({ id: 's1', type: 'VACATION', status: 'PENDING', employee_id: 'ana', approver_id: 'th', ...extra });
const conPermiso = { hasPermission: () => true, getScope: () => 'ALL' };

describe('las que aprueba Talento Humano', () => {
    beforeEach(() => { base.rpc.mockReset(); base.fila = pide(); });

    it('la fila llega diciendo a quién le toca', async () => {
        base.rpc.mockResolvedValue({ data: [{ id: 's1', a_mi: false, quien: 'th', nombre: 'Marta Elena Ruiz Paz' }], error: null });
        const { data } = await fetchApprovalRequestById('s1');
        expect(base.rpc).toHaveBeenCalledWith('a_quien_le_tocan', { p_solicitudes: ['s1'] });
        expect(puedeDecidirSolicitud(data, { miId: ADMIN, ...conPermiso })).toBe(false);
        expect(aQuienLeToca(data, ADMIN)).toMatch(/^Esta solicitud la aprueba Marta .+\.$/);
    });

    it('a quien le toca ve los botones y ninguna línea', async () => {
        base.rpc.mockResolvedValue({ data: [{ id: 's1', a_mi: true, quien: 'th', nombre: 'Marta Ruiz' }], error: null });
        const { data } = await fetchApprovalRequestById('s1');
        expect(puedeDecidirSolicitud(data, { miId: 'th', ...conPermiso })).toBe(true);
        expect(aQuienLeToca(data, 'th')).toBe('');
    });

    it('si la pregunta falla, la solicitud se abre igual', async () => {
        base.rpc.mockResolvedValue({ data: null, error: { message: 'no existe' } });
        const { data } = await fetchApprovalRequestById('s1');
        expect(data.id).toBe('s1');
        expect(puedeDecidirSolicitud(data, { miId: ADMIN, ...conPermiso })).toBe(true);
    });

    it('no pregunta por lo resuelto, el cambio de turno ni lo de la sucursal', async () => {
        for (const f of [{ status: 'APPROVED' }, { type: 'SHIFT_CHANGE' }, { type: 'ANNULMENT_REQUEST' }]) {
            base.fila = pide(f);
            await fetchApprovalRequestById('s1');
        }
        expect(base.rpc).not.toHaveBeenCalled();
    });

    it('quien la suple la ve en la bandeja, sin poder decidirla', () => {
        const r = pide({ approver: { id: 'th' }, le_toca: { a_mi: false, quien: 'th' } });
        const reglas = reglasDeBandeja({ miId: ADMIN, soloMio: false, canApprove: true, hasPermission: () => true });
        expect(reglas.visible(r)).toBe(true);
        expect(reglas.puedeDecidir(r)).toBe(false);
    });
});
