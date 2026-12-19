import { describe, it, expect } from 'vitest';
import { faltaDelTraslado } from '@nucleo/utils/preventa';

const fila = (o) => ({ id: 1, estado: 'pendiente', cantidad: 2, ...o });

describe('faltaDelTraslado', () => {
    it('sin traslado o recibido: no falta nada', () => {
        expect(faltaDelTraslado(fila({}))).toBeNull();
        expect(faltaDelTraslado(fila({ traslado_estado: 'recibido', traslado_llegaron: 2 }))).toBeNull();
    });
    it('en camino o incompleto: dice cuántas llegaron', () => {
        expect(faltaDelTraslado(fila({ traslado_estado: 'parcial', traslado_llegaron: 1, traslado_por_llegar: 1 }))).toBe('Falta recibir el traslado: llegaron 1 de 2.');
        expect(faltaDelTraslado(fila({ traslado_estado: 'enviado' }))).toBe('Falta recibir el traslado: llegaron 0 de 2.');
    });
    it('el traslado no viene: no frena, la sucursal lo resolvió (igual que el servidor)', () => {
        expect(faltaDelTraslado(fila({ traslado_estado: 'rechazado' }))).toBeNull();
        expect(faltaDelTraslado(fila({ estado: 'lista', traslado_estado: 'sin_existencia' }))).toBeNull();
        expect(faltaDelTraslado(fila({ traslado_estado: 'parcial', traslado_llegaron: 1, traslado_por_llegar: 0 }))).toBeNull();
    });
    it('un pedido: mira los renglones que irían a caja', () => {
        const r = { renglones: [fila({ id: 1 }), fila({ id: 2, cantidad: 3, traslado_estado: 'pedido', traslado_llegaron: 0 })] };
        expect(faltaDelTraslado(r)).toBe('Falta recibir el traslado: llegaron 0 de 3.');
        const yaFacturada = { renglones: [fila({ traslado_estado: 'pedido', preventa_estado: 'facturada' })] };
        expect(faltaDelTraslado(yaFacturada)).toBeNull();
    });
});
