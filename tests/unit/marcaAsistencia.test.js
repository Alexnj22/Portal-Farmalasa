import { describe, expect, it } from 'vitest';
import { marcaAsistenciaAlFinal, marcaAsistenciaEl, textoDeMarcaAsistencia } from '@nucleo/utils/marcaAsistencia';
import { estadoDeAsistencia } from '@nucleo/utils/estadoDeAsistencia';

const con = (...periodos) => ({ marca_periodos: periodos.map(([desde, marca]) => ({ desde, marca })), marca_motivo: 'Por su contrato' });
const nunca = con(['2000-01-01', false]);

describe('quién marca asistencia', () => {
    it('por defecto marca, también si la ficha no trae el dato', () => {
        for (const e of [{}, null, { marca_periodos: null }, { marca_periodos: [] }]) expect(marcaAsistenciaEl(e, '2027-01-05')).toBe(true);
    });
    it('cada día vale lo que regía ese día, aunque después cambie otra vez', () => {
        const e = con(['2000-01-01', false], ['2027-01-20', true], ['2027-02-01', false]);
        expect(['2027-01-05', '2027-01-19', '2027-01-20', '2027-01-31', '2027-02-01'].map((d) => marcaAsistenciaEl(e, d)))
            .toEqual([false, false, true, true, false]);
        expect(marcaAsistenciaAlFinal(e)).toBe(false);
        expect(marcaAsistenciaEl(con(['2027-01-10', false]), '2027-01-09')).toBe(true);
    });
    it('la ficha dice lo de hoy, lo programado y el motivo', () => {
        expect(textoDeMarcaAsistencia(nunca, '2027-01-05')).toBe('No marca. Cumple su horario y no se le cuentan ausencias. Motivo: Por su contrato');
        expect(textoDeMarcaAsistencia(con(['2027-01-10', false]), '2027-01-05')).toMatch(/^Marca su entrada y su salida\. Desde el 10 de enero, no marca\. Motivo/);
        expect(textoDeMarcaAsistencia(con(['2000-01-01', false], ['2027-01-20', true]), '2027-02-05')).toBe('Marca su entrada y su salida.');
        expect(textoDeMarcaAsistencia({}, '2027-01-05')).toBe('Marca su entrada y su salida.');
    });
    it('en el monitor no sale «sin marcar», y si marca se ve su marca', () => {
        const hoy = new Date(2026, 9, 5, 10, 0, 0);
        const dia = { customStart: '07:00', customEnd: '16:00', isOff: false };
        const weekly_roster = Object.fromEntries(['0', '1', '2', '3', '4', '5', '6'].map((k) => [k, dia]));
        expect(estadoDeAsistencia({ weekly_roster, attendance: [] }, [], hoy).status).toBe('PENDING');
        expect(estadoDeAsistencia({ ...nunca, weekly_roster, attendance: [] }, [], hoy).status).toBe('NO_MARCA');
        const m = { timestamp: new Date(2026, 9, 5, 7, 0).toISOString(), type: 'IN' };
        expect(estadoDeAsistencia({ ...nunca, weekly_roster, attendance: [m] }, [], hoy).status).toBe('WORKING');
    });
});
