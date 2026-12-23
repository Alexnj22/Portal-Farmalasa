import { describe, expect, it } from 'vitest';
import { marcaAsistenciaEl, textoDeMarcaAsistencia } from '@nucleo/utils/marcaAsistencia';
import { estadoDeAsistencia } from '@nucleo/utils/estadoDeAsistencia';

const no = (desde = null) => ({ marca_asistencia: false, marca_asistencia_desde: desde, no_marca_motivo: 'Por su contrato' });

describe('quién marca asistencia', () => {
    it('por defecto marca, también si la ficha no trae el dato', () => {
        expect(marcaAsistenciaEl({}, '2027-01-05')).toBe(true);
        expect(marcaAsistenciaEl(null, '2027-01-05')).toBe(true);
    });
    it('sin fecha vale siempre; con fecha, antes rige lo contrario', () => {
        expect(marcaAsistenciaEl(no(), '2020-01-01')).toBe(false);
        expect(marcaAsistenciaEl(no('2027-01-10'), '2027-01-09')).toBe(true);
        expect(marcaAsistenciaEl(no('2027-01-10'), '2027-01-10')).toBe(false);
        expect(marcaAsistenciaEl({ marca_asistencia: true, marca_asistencia_desde: '2027-01-10' }, '2027-01-09')).toBe(false);
    });
    it('la ficha dice el motivo y, si aún no empieza, desde cuándo', () => {
        expect(textoDeMarcaAsistencia(no(), '2027-01-05')).toBe('No marca. Cumple su horario y no se le cuentan ausencias. Motivo: Por su contrato');
        expect(textoDeMarcaAsistencia(no('2027-01-10'), '2027-01-05')).toMatch(/desde el 10 de enero/);
        expect(textoDeMarcaAsistencia({}, '2027-01-05')).toBe('Marca su entrada y su salida.');
    });
    it('en el monitor no sale «sin marcar», y si marca se ve su marca', () => {
        const hoy = new Date(2026, 9, 5, 10, 0, 0);
        const dia = { customStart: '07:00', customEnd: '16:00', isOff: false };
        const weekly_roster = Object.fromEntries(['0', '1', '2', '3', '4', '5', '6'].map((k) => [k, dia]));
        expect(estadoDeAsistencia({ weekly_roster, attendance: [] }, [], hoy).status).toBe('PENDING');
        expect(estadoDeAsistencia({ ...no(), weekly_roster, attendance: [] }, [], hoy).status).toBe('NO_MARCA');
        const m = { timestamp: new Date(2026, 9, 5, 7, 0).toISOString(), type: 'IN' };
        expect(estadoDeAsistencia({ ...no(), weekly_roster, attendance: [m] }, [], hoy).status).toBe('WORKING');
    });
});
