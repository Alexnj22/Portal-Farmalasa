import { describe, expect, it } from 'vitest';
import { faltaParaIngreso, vacacionEnCurso } from '@nucleo/utils/reingresoYRecontratacion';

const vac = { type: 'VACATION', date: '2026-12-20', metadata: { endDate: '2027-01-03' } };
const f = { recall_date: '2026-12-27', recall_shift_id: '1', recall_reason: 'Cobertura' };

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
