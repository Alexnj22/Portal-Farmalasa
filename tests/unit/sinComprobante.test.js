import { describe, expect, it } from 'vitest';
import { avisoDeSentido, faltaEnMotivo, notaSinComprobante, sentidoQueSuena } from '@nucleo/utils/sinComprobante';

describe('sinComprobante', () => {
    it('el porqué se elige; «Otro motivo» exige escribirlo', () => {
        expect(faltaEnMotivo('SALIDA', '')).toBe('Elige por qué no hay comprobante.');
        expect(faltaEnMotivo('SALIDA', 'NO_DIERON')).toBeNull();
        expect(faltaEnMotivo('SALIDA', 'OTRO', 'no')).toBe('Escribe por qué no hay comprobante.');
        expect(faltaEnMotivo('ENTRADA', 'ANTICIPO')).toBe('Elige por qué no hay comprobante.');
        expect(notaSinComprobante('SALIDA', 'LLEGA_DESPUES', 'mañana')).toBe('La factura llega después: mañana');
        expect(notaSinComprobante('SALIDA', 'OTRO', 'se mojó el papel')).toBe('se mojó el papel');
        // La nota pasa el mínimo del servidor (5 letras).
        expect(notaSinComprobante('ENTRADA', 'NO_DIERON').length).toBeGreaterThanOrEqual(5);
    });
    it('avisa cuando lo escrito suena al otro sentido', () => {
        expect(sentidoQueSuena('Pago de créditos de gasolina')).toBe('SALIDA');
        expect(sentidoQueSuena('Reintegro de caja chica')).toBe('ENTRADA');
        expect(sentidoQueSuena('devolución a cliente')).toBeNull();
        expect(sentidoQueSuena('pago y abono')).toBeNull();
        expect(sentidoQueSuena('EDGAR REMBERTO DELGADO')).toBeNull();
        expect(avisoDeSentido('ENTRADA', 'Se compró gasolina')).toMatch(/parece una salida/);
        expect(avisoDeSentido('SALIDA', 'Se compró gasolina')).toBeNull();
    });
});
