import { describe, expect, it } from 'vitest';
import { abiertaAhora, ahoraEnSV, alertasDeSucursal, completitudDelPerfil, conHorarioDelDia, filasDeProximosDias, horarioDeHoy, leerAjustes } from '@nucleo/utils/sucursales';

const semana = { 1: { isOpen: true, start: '07:00', end: '19:00' }, 0: { isOpen: false } };

describe('sucursales', () => {
    it('abierta o cerrada según el horario del día', () => {
        expect(abiertaAhora({ weeklyHours: semana }, 1, '10:00').status).toBe('OPEN');
        expect(abiertaAhora({ weeklyHours: semana }, 1, '19:00').status).toBe('CLOSED');
        expect(abiertaAhora({ weeklyHours: semana }, 0, '10:00').label).toBe('Cerrado hoy');
        expect(abiertaAhora({}, 1, '10:00').status).toBe('UNKNOWN');
        expect(horarioDeHoy({ weeklyHours: semana }, 0)).toBe('CERRADO');
    });
    it('el horario del día manda sobre el de la semana', () => {
        const lunes = '2026-12-21';
        const corto = conHorarioDelDia({ id: 4, weeklyHours: semana }, lunes, { abre: '08:00:00', cierra: '17:00:00', origen: 'especial' });
        expect(abiertaAhora(corto, 1, '18:00').label).toBe('Cerrado ahora');
        expect(abiertaAhora(corto, 1, '16:59').status).toBe('OPEN');
        expect(horarioDeHoy(corto, 1)).toMatch(/^8:00.*5:00/);
        expect(corto.weeklyHours[0]).toBe(semana[0]);
        // No abre ese día; y al revés: cerrada los domingos, pero este sí abre.
        expect(horarioDeHoy(conHorarioDelDia({ weeklyHours: semana }, lunes, null), 1)).toBe('CERRADO');
        expect(abiertaAhora(conHorarioDelDia({ weeklyHours: semana }, '2026-12-20', { abre: '10:00:00', cierra: '18:00:00' }), 0, '11:00').status).toBe('OPEN');
        // Sin horario cargado sigue siendo «no se sabe», no «cerrado».
        expect(abiertaAhora(conHorarioDelDia({}, lunes, null), 1, '10:00').status).toBe('UNKNOWN');
        // El semanal también llega como texto.
        expect(horarioDeHoy(conHorarioDelDia({ weekly_hours: JSON.stringify(semana) }, lunes, null), 1)).toBe('CERRADO');
    });
    it('los próximos días dicen las horas y cuándo no salen de los turnos', () => {
        const filas = filasDeProximosDias([
            { fecha: '2026-12-23', abre: '07:00', cierra: '22:00', origen: 'turnos' },
            { fecha: '2026-12-24', abre: '07:00', cierra: '19:00', origen: 'especial' },
            { fecha: '2026-12-25', abre: null, cierra: null, origen: null },
            { fecha: '2027-01-04', abre: '07:00', cierra: '22:00', origen: 'semanal' },
        ]);
        expect(filas.map((f) => f.dia)).toEqual(['Hoy', 'Jueves 24', 'Viernes 25', 'Lunes 4']);
        expect(filas.map((f) => f.nota)).toEqual([null, 'Día especial', null, 'Horario habitual']);
        expect(filas[1].horas).toMatch(/^7:00.*7:00/);
        expect(filas[2]).toMatchObject({ abre: false, horas: 'Cerrada' });
        expect(filasDeProximosDias(undefined)).toEqual([]);
    });
    it('la hora de El Salvador es UTC−6', () => {
        expect(ahoraEnSV(Date.parse('2026-10-05T17:40:00Z'))).toEqual({ dia: 1, hora: '11:40' });
        expect(ahoraEnSV(Date.parse('2026-10-05T03:00:00Z'))).toEqual({ dia: 0, hora: '21:00' });
    });
    it('una farmacia sin regente ni jefe tiene alertas críticas; los íconos van por nombre', () => {
        const r = alertasDeSucursal({ type: 'FARMACIA', address: 'x', phone: '1', weeklyHours: semana, settings: '{"propertyType":"OWNED"}' }, Date.parse('2026-10-05T12:00:00Z'), []);
        expect(r.critica).toBe(true);
        expect(r.list.map((a) => a.message)).toEqual(expect.arrayContaining(['Falta jefe de sucursal', 'Falta regente', 'Falta permiso SRS']));
        expect(typeof r.list[0].icono).toBe('string');
    });
    it('una bodega completa no tiene alertas', () => {
        const r = alertasDeSucursal({ type: 'BODEGA', address: 'x', phone: '1', propertyType: 'OWNED' }, Date.now(), []);
        expect(r).toMatchObject({ hasAlerts: false, message: 'Operativa' });
    });
    it('el perfil y los ajustes en texto', () => {
        expect(leerAjustes('{"a":1}')).toEqual({ a: 1 });
        expect(leerAjustes('roto')).toEqual({});
        expect(completitudDelPerfil({ type: 'BODEGA', propertyType: 'OWNED' })).toEqual({ legal: 100, property: 100, services: 100 });
    });
});
