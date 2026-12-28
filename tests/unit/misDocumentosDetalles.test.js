// «Mis documentos»: qué dice cada ficha, qué día se puede cambiar y el número de la pestaña.
import { describe, expect, it } from 'vitest';
import { resumenDePersonal } from '@nucleo/utils/movimientoTexto';
import { motivoDelDia } from '@nucleo/utils/cambioDeTurno';
import { motivoParaNoEnviar } from '@nucleo/utils/solicitudPersonal';
import { pestanasDeDocumentos } from '@nucleo/utils/misDocumentos';
import { hoySV } from '@nucleo/utils/fecha';

const de = (type, metadata) => ({ type, metadata });

describe('la línea de cada solicitud personal', () => {
    it.each([
        [de('VACATION', { startDate: '2027-01-08', endDate: '2027-01-22' }), /08.*ene.* – 22.*ene/],
        [de('PERMIT', { permissionDates: ['2027-01-12', '2027-01-09'] }), /^09.*ene.*, 12.*ene/],
        [de('DISABILITY', { startDate: '2027-01-08', endDate: '2027-01-08', days: '1' }), / · 1 día$/],
        [de('SHIFT_CHANGE', { targetEmployeeId: 'b', targetEmployeeName: 'Beto Muestra', date: '2027-01-09' }), /^Con Beto Muestra · 09/],
        [de('ADVANCE', { amount: '50' }), /^\$50\.00$/],
        [de('CERTIFICATE', { certificateType: 'LABORAL' }), /^Laboral$/],
        [de('OVERTIME', { date: '2027-01-09', hours: 2 }), / · 2 h$/],
    ])('%o', (req, esperado) => { expect(resumenDePersonal(req)).toMatch(esperado); });

    it('a la otra persona del cambio no se le repite su nombre', () => {
        const r = de('SHIFT_CHANGE', { targetEmployeeId: 'b', targetEmployeeName: 'Beto Muestra', date: '2027-01-09' });
        expect(resumenDePersonal(r, 'b')).toMatch(/^09/);
    });
});

describe('el día del cambio de turno', () => {
    const quien = { nombrePropio: 'Ana Ruiz', nombreCompanero: 'Beto Paz', esPropia: true };
    const trabaja = { trabaja: true }, libre = { trabaja: false };
    it('sin horario publicado no se pide', () => {
        const motivo = motivoDelDia({ propio: null, companero: trabaja }, quien);
        expect(motivo).toBe('El horario de Ana Ruiz para ese día no está publicado.');
        expect(motivoDelDia({ propio: trabaja, companero: null }, quien)).toMatch(/Beto Paz/);
        const falta = { empleadoId: 'a', tipo: 'SHIFT_CHANGE', nota: 'x', payload: { targetEmployeeId: 'b', date: hoySV() } };
        expect(motivoParaNoEnviar({ ...falta, diaSinCambio: motivo })).toBe(motivo);
        expect(motivoParaNoEnviar(falta)).toBeNull();
    });
    it('los dos libres, tampoco; uno libre, sí', () => {
        expect(motivoDelDia({ propio: libre, companero: libre }, quien)).toMatch(/Los dos tienen libre/);
        expect(motivoDelDia({ propio: libre, companero: trabaja }, quien)).toBeNull();
    });
    it('sin leer, o por otra persona sin ver ninguno, no se afirma nada', () => {
        expect(motivoDelDia(null, quien)).toBeNull();
        expect(motivoDelDia({ propio: null, companero: null }, { ...quien, esPropia: false })).toBeNull();
        expect(motivoDelDia({ propio: null, companero: null }, quien)).toMatch(/Ana Ruiz/);
    });
});

it('«Mis solicitudes» cuenta las que esperan mi respuesta', () => {
    expect(pestanasDeDocumentos([], 2).find((t) => t.key === 'SOLICITUDES').cuenta).toBe(2);
    expect(pestanasDeDocumentos([]).find((t) => t.key === 'SOLICITUDES').cuenta).toBe(0);
});
