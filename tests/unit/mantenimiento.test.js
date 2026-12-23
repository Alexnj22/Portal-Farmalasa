import { describe, expect, it } from 'vitest';
import { horasDelCandado, INTERRUPTOR, rotuloDeInterruptor, SIN_NOMBRE, tiempoRestante, faltaParaCobrar, detalleDeCobro } from '@nucleo/utils/mantenimiento';

describe('mantenimiento', () => {
    it('todo freno del CHECK de traslado_interruptor tiene nombre', () => {
        // La lista del CHECK (20260918022307). Una acción nueva ahí sin nombre acá
        // sale como «Movimiento sin nombre»: pasó con `anular`.
        for (const a of ['enviar', 'recibir', 'devolver_enviar', 'devolver_recibir', 'sobrante_enviar', 'sobrante_recibir', 'anular']) {
            expect(INTERRUPTOR[a], a).toBeTruthy();
        }
        expect(rotuloDeInterruptor('otra')).toBe(SIN_NOMBRE);
    });
    it('lo que le falta a un candado', () => {
        const ahora = Date.parse('2026-10-05T12:00:00Z');
        expect(tiempoRestante('2026-10-05T12:28:30Z', ahora)).toBe('faltan 28 min');
        expect(tiempoRestante('2026-10-05T15:05:00Z', ahora)).toBe('faltan 3 h 5 min');
        expect(tiempoRestante('2026-10-05T11:00:00Z', ahora)).toBe('vencido');
    });
    it('las horas de un candado', () => {
        expect(horasDelCandado({ locked_at: '2026-10-05T12:00:00Z', expires_at: '2026-10-05T16:10:00Z' })).toBe('4');
        expect(horasDelCandado({ locked_at: '2026-10-05T12:00:00Z', expires_at: '2026-10-05T12:10:00Z' })).toBe('1');
    });
});

describe('cobro desde el portal por sucursal (2026-12-11)', () => {
    const ahora = Date.parse('2026-12-11T16:00:00Z');
    it('lista con caja viva y terminal', () => {
        const s = { caja_latido: '2026-12-11T15:58:00Z', terminales: 1, cobros: 0 };
        expect(faltaParaCobrar(s, ahora)).toEqual([]);
        expect(detalleDeCobro(s, ahora)).toBe('Lista para cobrar');
        expect(detalleDeCobro({ ...s, cobros: 3 }, ahora)).toBe('Lista · 3 cobros hechos');
    });
    it('dice qué falta', () => {
        expect(faltaParaCobrar({ caja_latido: null, terminales: 0 }, ahora))
            .toEqual(['No tiene caja de impresión', 'Sin POS de tarjeta registrado']);
        expect(faltaParaCobrar({ caja_latido: '2026-12-11T15:59:00Z', terminales: 1, equipos_de_caja: 0 }, ahora)).toEqual(['Sin computadora de caja registrada']);
        expect(faltaParaCobrar({ caja_latido: '2026-12-11T15:59:00Z', terminales: 1, equipos_de_caja: 1 }, ahora)).toEqual([]);
        expect(faltaParaCobrar({ caja_latido: '2026-12-11T15:00:00Z', terminales: 1 }, ahora))
            .toEqual(['La caja de impresión no da señal']);
    });
});
