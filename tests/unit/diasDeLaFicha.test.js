// La ficha mostraba toda la semana libre: sólo entendía turnos del catálogo, y
// los horarios usan horas propias.
import { describe, expect, it } from 'vitest';
import { diasDeLaFicha } from '@nucleo/utils/miPerfil';

const propias = { isOff: false, shiftId: '', customStart: '08:00', customEnd: '17:00', hasLunch: true, lunchStart: '13:00', lunchMinutes: 60 };

describe('los turnos de la semana en la ficha', () => {
    it('lee las horas propias, el almuerzo y el día libre', () => {
        const dias = diasDeLaFicha({ 1: propias, 0: { isOff: true, shiftId: '', customStart: '', customEnd: '' } });
        expect(dias).toHaveLength(7);
        expect(dias[0]).toEqual({ dia: 'Lunes', trabaja: true, inicio: '08:00', fin: '17:00', almuerzo: { inicio: '13:00', minutos: 60 }, horas: 8 });
        expect(dias[6]).toMatchObject({ dia: 'Domingo', trabaja: false });
    });
    it('sigue leyendo un turno del catálogo, suelto o dentro del día', () => {
        const turnos = [{ id: 5, start: '07:00', end: '12:00' }];
        const dias = diasDeLaFicha({ 1: '5', 2: { shiftId: '5' } }, turnos);
        expect(dias.slice(0, 2).map((d) => [d.inicio, d.fin, d.horas])).toEqual([['07:00', '12:00', 5], ['07:00', '12:00', 5]]);
    });
});
