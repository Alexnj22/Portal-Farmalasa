import { describe, it, expect, vi, beforeEach } from 'vitest';
import { faltaParaOtraFecha, finDeLasMismas, misVacaciones } from '@nucleo/utils/planDeVacaciones';
import { misSolicitudes } from '@nucleo/utils/misDocumentos';
import { resumenDePersonal } from '@nucleo/utils/movimientoTexto';
import { LAS_APRUEBA_TALENTO_HUMANO } from '@nucleo/utils/bandejaDeSolicitudes';

const mocks = vi.hoisted(() => ({ avanzar: vi.fn(), insertar: vi.fn(), actualizar: vi.fn(), avisar: vi.fn(() => Promise.resolve()) }));
vi.mock('@nucleo/data/vacationPlans', () => ({
    avanzarPlanDeVacaciones: mocks.avanzar, insertVacationPlan: mocks.insertar, updateVacationPlan: mocks.actualizar,
    fetchVacationHeaders: vi.fn(), fetchVacationChangeRequests: vi.fn(), fetchVacationPlans: vi.fn(),
    fetchOverlappingVacationPlans: vi.fn(async () => ({ data: [], error: null })),
}));
vi.mock('@nucleo/utils/notify', () => ({ notifyEmployees: mocks.avisar }));
const { createVacationPlanSlice } = await import('@nucleo/store/slices/vacationPlanSlice');

const HOY = '2027-01-10';
const plan = (id, x) => ({ id, status: 'PRE_APPROVED', start_date: '2027-04-05', end_date: '2027-04-19', days: 15, ...x });

describe('mis vacaciones', () => {
    it('muestra las que vienen, sin borradores ni pasadas, la más cercana primero', () => {
        const r = misVacaciones([plan('b', { start_date: '2027-08-02', end_date: '2027-08-16', status: 'CONFIRMED' }), plan('a'),
            plan('borrador', { status: 'DRAFT' }), plan('pasada', { start_date: '2026-09-05', end_date: '2026-09-21', status: 'CONFIRMED' })], [], HOY);
        expect(r.map((p) => p.id)).toEqual(['a', 'b']);
        expect(r.every((p) => p.sePuedeCambiar)).toBe(true);
    });
    it('no deja pedir otro cambio con uno en espera ni en unas ya empezadas', () => {
        const s = { type: 'VACATION_CHANGE', status: 'PENDING', metadata: { vacation_plan_id: 'a' } };
        expect(misVacaciones([plan('a')], [s], HOY)[0]).toMatchObject({ sePuedeCambiar: false, cambio: s });
        expect(misVacaciones([plan('a')], [{ ...s, status: 'REJECTED' }], HOY)[0].sePuedeCambiar).toBe(true);
        expect(misVacaciones([plan('a', { start_date: HOY })], [], HOY)[0].sePuedeCambiar).toBe(false);
    });
    it('dice qué falta y conserva los días', () => {
        const p = plan('a');
        expect(finDeLasMismas(p, '2027-06-14')).toBe('2027-06-28');
        expect(faltaParaOtraFecha(p, { inicio: '', motivo: 'x' }, HOY).campo).toBe('inicio');
        expect(faltaParaOtraFecha(p, { inicio: HOY, motivo: 'x' }, HOY).campo).toBe('inicio');
        expect(faltaParaOtraFecha(p, { inicio: p.start_date, motivo: 'x' }, HOY).campo).toBe('inicio');
        expect(faltaParaOtraFecha(p, { inicio: '2027-06-14', motivo: ' ' }, HOY).campo).toBe('motivo');
        expect(faltaParaOtraFecha(p, { inicio: '2027-06-14', motivo: 'viaje' }, HOY)).toBeNull();
    });
    it('el cambio pedido sale en lo propio, con sus fechas, y lo aprueba Talento Humano', () => {
        const r = { id: 'c', type: 'VACATION_CHANGE', status: 'PENDING', employee_id: 'yo', created_at: '2027-01-10T10:00:00Z',
            metadata: { requested_start: '2027-06-14', requested_end: '2027-06-28' } };
        expect(misSolicitudes([r], 'yo').mias).toHaveLength(1);
        expect(resumenDePersonal(r)).toMatch(/^Pide del 14.* – 28/);
        expect(LAS_APRUEBA_TALENTO_HUMANO.has('VACATION_CHANGE')).toBe(true);
    });
});

describe('el plan del año en el store', () => {
    let estado; let slice;
    const set = (f) => Object.assign(estado, typeof f === 'function' ? f(estado) : f);
    beforeEach(() => {
        vi.clearAllMocks();
        estado = { appendAuditLog: vi.fn(), employees: [{ id: 'e', name: 'Ana', status: 'ACTIVO' }], branches: [] };
        slice = createVacationPlanSlice(set, () => estado);
        Object.assign(estado, slice, { vacationHeaders: [{ id: 'h', status: 'PRE_APPROVED' }], vacationPlans: [plan('a', { employee_id: 'e' })] });
    });
    it('confirmar el plan mueve lo que movió la base y avisa a cada quien', async () => {
        mocks.avanzar.mockResolvedValue({ data: [plan('a', { employee_id: 'e' })], error: null });
        expect(await estado.avanzarPlan('h', 'CONFIRMED')).toEqual({ ok: true, cuantos: 1 });
        expect(estado.vacationPlans[0].status).toBe('CONFIRMED');
        expect(mocks.avisar).toHaveBeenCalledTimes(1);
    });
    it('si la base dice que no, nada cambia ni se avisa', async () => {
        mocks.avanzar.mockResolvedValue({ data: null, error: { message: 'no' } });
        expect((await estado.avanzarPlan('h', 'CONFIRMED')).ok).toBe(false);
        expect(estado.vacationPlans[0].status).toBe('PRE_APPROVED');
        expect(mocks.avisar).not.toHaveBeenCalled();
    });
    it('confirmar uno que no se guardó devuelve false y no avisa', async () => {
        mocks.actualizar.mockResolvedValue({ data: null, error: { message: 'no' } });
        expect(await estado.updateVacationPlanStatus('a', 'CONFIRMED')).toBe(false);
        expect(mocks.avisar).not.toHaveBeenCalled();
    });
    it('confirmar uno avisa con las fechas que quedaron en la base', async () => {
        mocks.actualizar.mockResolvedValue({ data: plan('a', { employee_id: 'e', status: 'CONFIRMED', start_date: '2027-06-14', end_date: '2027-06-28' }), error: null });
        expect(await estado.updateVacationPlanStatus('a', 'CONFIRMED')).toBe(true);
        expect(mocks.avisar.mock.calls[0][1].metadata).toMatchObject({ startDate: '2027-06-14', endDate: '2027-06-28' });
        expect(estado.vacationPlans[0].start_date).toBe('2027-06-14');
    });
    it('guarda la hora de salida y de vuelta', async () => {
        mocks.insertar.mockResolvedValue({ data: { id: 'n', employee_id: 'e' }, error: null });
        await estado.createVacationPlan({ year: 2027, employee_id: 'e', branch_id: 1, start_date: '2027-09-05', end_date: '2027-09-21', start_time: '12:00', end_time: null });
        expect(mocks.insertar.mock.calls[0][0]).toMatchObject({ start_time: '12:00', end_time: null });
        mocks.actualizar.mockResolvedValue({ data: {}, error: null });
        await estado.updateVacationPlan('a', { start_date: '2027-09-05', end_date: '2027-09-21', end_time: '08:00' });
        expect(mocks.actualizar.mock.calls[0][1]).toMatchObject({ start_time: null, end_time: '08:00' });
    });
});
