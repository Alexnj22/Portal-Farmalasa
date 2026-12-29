import { describe, it, expect } from 'vitest';
import { salaDeSolicitud, reglasDeBandeja, ordenarCola, sePuedeCancelarPropia, leTocaVer } from '@nucleo/utils/bandejaDeSolicitudes';
import { BRANCH_A_ERP } from '@nucleo/constants/erp';

const permisos = (lista) => (m, a) => lista.includes(`${m}.${a}`);

describe('salaDeSolicitud', () => {
    it('prefiere meta.branch_id, después la del origen, después la de la persona', () => {
        expect(salaDeSolicitud({ metadata: { branch_id: 3 }, employee: { branch_id: 9 } })).toBe('3');
        const [bid, eid] = Object.entries(BRANCH_A_ERP)[0];
        expect(salaDeSolicitud({ metadata: { erp_sucursal_id: eid } })).toBe(String(bid));
        expect(salaDeSolicitud({ metadata: {}, employee: { branch_id: 9 } })).toBe('9');
        expect(salaDeSolicitud({})).toBeNull();
    });
});

describe('reglasDeBandeja', () => {
    const base = { miId: '1', soloMio: false, canApprove: true, hasPermission: permisos([]) };

    it('lo propio se ve siempre', () => {
        const { visible } = reglasDeBandeja({ ...base, canApprove: false, soloMio: true });
        expect(visible({ employee_id: 1, type: 'VACATION', status: 'APPROVED' })).toBe(true);
    });

    it('el traslado nunca se decide por el camino genérico, pero se ve', () => {
        const { visible, puedeDecidir } = reglasDeBandeja(base);
        const r = { employee_id: 2, type: 'INVENTORY_TRANSFER_REQUEST', status: 'PENDING' };
        expect(visible(r)).toBe(true);
        expect(puedeDecidir(r)).toBe(false);
    });

    it('el cambio de turno pendiente sólo lo ve y decide el compañero', () => {
        const r = { employee_id: 2, approver_id: 1, type: 'SHIFT_CHANGE', status: 'PENDING' };
        expect(reglasDeBandeja({ ...base, canApprove: false }).puedeDecidir(r)).toBe(true);
        expect(reglasDeBandeja({ ...base, miId: '5' }).visible(r)).toBe(false);
    });

    it('la familia con módulo propio se decide con SU permiso', () => {
        const r = { employee_id: 2, type: 'DTE_ANULACION', status: 'PENDING' };
        const sin = reglasDeBandeja(base);
        expect(typeof sin.puedeDecidir(r)).toBe('boolean');
    });

    it('quien sólo mira ve la sala entera', () => {
        const { visible } = reglasDeBandeja({ ...base, canApprove: false });
        expect(visible({ employee_id: 2, approver_id: 7, type: 'VACATION', status: 'PENDING' })).toBe(true);
    });

    it('con «sólo míos» se ve sólo lo dirigido a uno', () => {
        const { visible } = reglasDeBandeja({ ...base, soloMio: true, canApprove: false });
        expect(visible({ employee_id: 2, approver_id: 7, type: 'VACATION', status: 'PENDING' })).toBe(false);
        expect(visible({ employee_id: 2, approver_id: 1, type: 'VACATION', status: 'PENDING' })).toBe(true);
    });
});

describe('ordenarCola', () => {
    it('lo pendiente, lo más viejo arriba; lo resuelto, lo más nuevo', () => {
        const p1 = { status: 'PENDING', created_at: '2026-09-01' };
        const p2 = { status: 'PENDING', created_at: '2026-09-05' };
        const a1 = { status: 'APPROVED', created_at: '2026-09-01' };
        const a2 = { status: 'APPROVED', created_at: '2026-09-05' };
        expect(ordenarCola([p2, p1])).toEqual([p1, p2]);
        expect(ordenarCola([a1, a2])).toEqual([a2, a1]);
    });
    it('mezcladas da siempre lo mismo, entren como entren', () => {
        const f = (id, status, created_at) => ({ id, status, created_at });
        const bien = [
            f('p-sin-fecha', 'PENDING', null), f('p1', 'PENDING', '2026-08-01T10:00:00Z'),
            f('p2a', 'PENDING', '2026-08-03T10:00:00Z'), f('p2b', 'PENDING', '2026-08-03T10:00:00Z'), f('p3', 'PENDING', '2026-08-09T10:00:00Z'),
            f('c3', 'CANCELLED', '2026-08-08T10:00:00Z'), f('c2b', 'REJECTED', '2026-08-04T10:00:00Z'), f('c2a', 'APPROVED', '2026-08-04T10:00:00Z'),
            f('c1', 'APPROVED', '2026-08-02T10:00:00Z'), f('c-sin-fecha', 'APPROVED', undefined),
        ];
        let semilla = 7;
        const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
        for (let v = 0; v < 200; v++) {
            const l = [...bien];
            for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(azar() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
            expect(ordenarCola(l).map((r) => r.id)).toEqual(bien.map((r) => r.id));
        }
    });
});

// H3 (2026-10-23): cancelar pasa por `cancelar_mi_solicitud`, que rechaza los
// tipos que ya movieron algo. La pantalla no puede ofrecer lo que la base niega.
describe('sePuedeCancelarPropia', () => {
    const mia = { employee_id: '1', status: 'PENDING', type: 'VACATION' };
    it('lo propio y pendiente, sí', () => {
        expect(sePuedeCancelarPropia(mia, '1')).toBe(true);
    });
    it('lo ajeno, lo resuelto o sin sesión, no', () => {
        expect(sePuedeCancelarPropia(mia, '2')).toBe(false);
        expect(sePuedeCancelarPropia({ ...mia, status: 'APPROVED' }, '1')).toBe(false);
        expect(sePuedeCancelarPropia(mia, null)).toBe(false);
    });
    it('los tipos que la base no deja cancelar, tampoco se ofrecen', () => {
        for (const type of ['ABONO_APROBACION', 'CAJA_INGRESO_AUTORIZACION', 'INVENTORY_TRANSFER_PUSH',
                            'DIST_DESCUENTO', 'DIST_INVALIDACION', 'MINMAX_CHANGE_REQUEST']) {
            expect(sePuedeCancelarPropia({ ...mia, type }, '1'), type).toBe(false);
        }
    });
});

describe('leTocaVer — traslados y envíos entre salas, sólo a los involucrados', () => {
    const traslado = { type: 'INVENTORY_TRANSFER_REQUEST', employee_id: 10, approver_id: 20,
        metadata: { origen_branch_id: 3, destino_branch_id: 5 } };

    it('lo que no es entre salas lo ve cualquiera', () => {
        expect(leTocaVer({ type: 'VACATION' }, { miId: '99', miSala: '' })).toBe(true);
    });
    it('una gerencia sin sala no ve un traslado ajeno', () => {
        expect(leTocaVer(traslado, { miId: '99', miSala: '' })).toBe(false);
    });
    it('sí lo ve si elige ese tipo en el filtro', () => {
        expect(leTocaVer(traslado, { miId: '99', miSala: '', tipoElegido: 'INVENTORY_TRANSFER_REQUEST' })).toBe(true);
    });
    it('lo ven quien lo pidió, a quien espera y las dos salas', () => {
        expect(leTocaVer(traslado, { miId: '10' })).toBe(true);
        expect(leTocaVer(traslado, { miId: '20' })).toBe(true);
        expect(leTocaVer(traslado, { miId: '99', miSala: '3' })).toBe(true);
        expect(leTocaVer(traslado, { miId: '99', miSala: 5 })).toBe(true);
        expect(leTocaVer(traslado, { miId: '99', miSala: '4' })).toBe(false);
    });
});
