import { beforeEach, describe, expect, it, vi } from 'vitest';

const base = vi.hoisted(() => ({ autorizarIngresoEnVacaciones: vi.fn(), cancelarIngresoEnVacaciones: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: () => ({}), channel: () => ({}), auth: {} } }));
vi.mock('@nucleo/data/schedules', async (orig) => ({ ...(await orig()), ...base }));
vi.mock('@nucleo/data/system', async (orig) => ({ ...(await orig()),
    fetchEmployeeEventForCancel: async () => ({ data: { type: 'VACATION_RECALL', employee_id: 'e1', metadata: {} }, error: null }) }));

import { useStaffStore } from '@nucleo/store/staffStore';
import { hoySV } from '@nucleo/utils/fecha';
import { conteoDelIngreso, eventoCorregible, eventoVigente, historialDeFicha, textoDeCancelado } from '@nucleo/utils/historialDeFicha';
import { diaDelIngreso, faltaParaIngreso, horasDelIngreso, textoDeIngresoAutorizado, vacacionEnCurso } from '@nucleo/utils/reingresoYRecontratacion';

import { consolidarDia, repartirExtra } from '../../supabase/functions/_shared/tiempoTrabajado.ts';

const vac = { type: 'VACATION', date: '2026-12-20', metadata: { endDate: '2027-01-03' } };
const f = { recall_date: '2026-12-27', recall_start: '08:00', recall_end: '17:00', recall_reason: 'Cobertura' };

describe('ingreso en vacaciones: suma horas debidas, así que exige vacaciones', () => {
    it('completo y dentro de sus vacaciones, se autoriza', () => expect(faltaParaIngreso(f, vac)).toBeNull());
    it('sin vacaciones en curso, no', () => {
        const terminada = { history: [{ ...vac, metadata: { endDate: '2026-12-24' } }] };
        expect(vacacionEnCurso(terminada, '2026-12-27')).toBeNull();
        expect(faltaParaIngreso(f, null)).toBe('Esta persona no está de vacaciones hoy.');
    });
    it('en una fecha fuera de sus vacaciones, no', () => {
        expect(faltaParaIngreso({ ...f, recall_date: '2027-01-04' }, vac)).toMatch(/dentro de sus vacaciones/);
        expect(faltaParaIngreso({ ...f, recall_date: '2027-01-03' }, vac)).toBeNull();
    });
    it('sin fecha de fin no se juzga la fecha', () => expect(faltaParaIngreso(f, { ...vac, metadata: {} })).toBeNull());
    it('incompleto, no', () => expect(faltaParaIngreso({ ...f, recall_reason: ' ' }, vac)).toMatch(/obligatorios/));
});

describe('ingreso en vacaciones: las horas de ese día', () => {
    it('sin la entrada o la salida, no', () => expect(faltaParaIngreso({ ...f, recall_end: '' }, vac)).toMatch(/salida/));
    it('con almuerzo pide sus horas y no lo cuenta', () => {
        const con = { ...f, recall_lunch: true, recall_lunch_start: '12:00', recall_lunch_end: '13:00' };
        expect(faltaParaIngreso(con, vac)).toBeNull();
        expect([horasDelIngreso(f), horasDelIngreso(con), horasDelIngreso({})]).toEqual([9, 8, null]);
        expect(diaDelIngreso(con)).toMatchObject({ isOff: false, shiftId: '', customStart: '08:00', customEnd: '17:00', hasLunch: true, lunchStart: '12:00' });
        expect(faltaParaIngreso({ ...con, recall_lunch_end: '' }, vac)).toMatch(/almuerzo/);
        expect(faltaParaIngreso({ ...con, recall_lunch_end: '11:00' }, vac)).toMatch(/regreso/);
    });
    it('se cancela, no se corrige', () => {
        const ev = { eventoId: 'x', type: 'VACATION_RECALL', metadata: {} };
        expect([eventoVigente(ev), eventoCorregible(ev), eventoCorregible({ ...ev, type: 'PERMIT' })]).toEqual([true, false, true]);
    });
});

describe('ingreso en vacaciones: se guarda en la base, todo o nada', () => {
    const hoy = hoySV();
    const form = { ...f, recall_date: hoy, recall_reason: ' Cobertura ' };
    beforeEach(() => {
        vi.clearAllMocks();
        useStaffStore.setState({ appendAuditLog: vi.fn(), traerEventoAlHistorial: vi.fn(),
            employees: [{ id: 'e1', name: 'Ana Paz', hours_owed: 2, history: [{ type: 'VACATION', date: hoy, metadata: {} }] }] });
    });
    it('autorizar manda el día completo y no suma horas: sólo dice lo previsto', async () => {
        base.autorizarIngresoEnVacaciones.mockResolvedValue({ data: { evento: 'v1', previstas: 9, publicada: false }, error: null });
        const r = await useStaffStore.getState().vacationRecallEmployee('e1', form);
        expect(base.autorizarIngresoEnVacaciones).toHaveBeenCalledWith('e1', hoy, expect.objectContaining({ customStart: '08:00', isOff: false }), 'Cobertura');
        expect(useStaffStore.getState().employees[0].hours_owed).toBe(2);
        expect(textoDeIngresoAutorizado(r)).toMatch(/Previsto: 9 h.*lo que marque.*sin publicar/);
    });
    it('si la base no lo guarda, no suma nada en pantalla', async () => {
        base.autorizarIngresoEnVacaciones.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'El ingreso de ese día ya está autorizado.' } });
        await expect(useStaffStore.getState().vacationRecallEmployee('e1', form)).rejects.toMatchObject({ message: /ya está autorizado/ });
        expect(useStaffStore.getState().employees[0].hours_owed).toBe(2);
    });
    it('cancelarlo lo deshace la base, no sólo marca el evento', async () => {
        base.cancelarIngresoEnVacaciones.mockResolvedValue({ data: { total: 2, dia_devuelto: false }, error: null });
        useStaffStore.setState((s) => ({ employees: [{ ...s.employees[0], hours_owed: 11 }] }));
        const r = await useStaffStore.getState().cancelEmployeeEvent('v1', 'No vino');
        expect(base.cancelarIngresoEnVacaciones).toHaveBeenCalledWith('v1', 'No vino');
        expect(useStaffStore.getState().employees[0].hours_owed).toBe(2);
        expect(textoDeCancelado(r)).toMatch(/revísalo/);
    });
});

// Los cuatro ejemplos con que se decidió la regla: turno de 8 a 6 con una hora
// de almuerzo. El tope en lo previsto y el resto los pone la base
// (`contar_ingreso_en_vacaciones`); esto prueba lo que ella lee de cada día.
describe('ingreso en vacaciones: se cuenta lo marcado, no lo previsto', () => {
    const en = (h) => new Date(`2026-12-28T${h}:00-06:00`);
    const turno = { inicio: en('08:00'), fin: en('18:00'), minutosPagados: 540, pausa: { inicio: en('12:00'), fin: en('13:00') }, lactancias: [] };
    const horas = (...marcas) => {
        const d = consolidarDia(marcas.map(([type, h]) => ({ type, timestamp: en(h).toISOString() })),
            { inicioDelDia: en('00:00'), finDelDia: en('23:59'), turno });
        const x = repartirExtra(d, { turnoExtra: false, minutosDeTH: 0 });
        return { a_favor: (d.minutosRegulares + x.autorizados) / 60, de_mas: x.sinAutorizar / 60, vino: !d.sinMarcas, falta: d.incompleta };
    };
    it.each([
        ['vino de 8 a 6', [['IN', '08:00'], ['OUT', '18:00']], { a_favor: 9, de_mas: 0, vino: true, falta: false }],
        ['llegó a las 9', [['IN', '09:00'], ['OUT', '18:00']], { a_favor: 8, de_mas: 0, vino: true, falta: false }],
        ['se quedó hasta las 7', [['IN', '08:00'], ['OUT', '19:00']], { a_favor: 9, de_mas: 1, vino: true, falta: false }],
        ['no vino', [], { a_favor: 0, de_mas: 0, vino: false, falta: false }],
    ])('%s', (_, marcas, esperado) => expect(horas(...marcas)).toEqual(esperado));
    it('sin la marca de salida, falta una marca', () => expect(horas(['IN', '08:00']).falta).toBe(true));
    it('el historial dice cómo va', () => {
        expect([{ horas_previstas: 9, conteo: 'PREVISTO' }, { conteo: 'CONTADO', hours_worked: 8 }, { conteo: 'POR_REVISAR' }, { conteo: 'NO_VINO' }].map(conteoDelIngreso))
            .toEqual(['Previsto: 9 h.', '8 h a su favor.', 'Por revisar: falta una marca.', 'No vino: ese día sigue de vacaciones.']);
        expect(conteoDelIngreso({ conteo: 'CONTADO', hours_worked: 8, status: 'CANCELLED' })).toBe('');
    });
});

describe('en el historial', () => {
    it('se llama «Ingreso en vacaciones», no «Regreso anticipado»', () => {
        const [ev] = historialDeFicha([{ event_type: 'VACATION_RECALL', event_date: '2026-12-22', category: 'Regreso anticipado', metadata: {} }]);
        expect(ev.category).toBe('Ingreso en vacaciones');
    });
});
