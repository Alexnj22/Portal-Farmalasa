// El borrador de «Cargar compra» frente a una propuesta que cambió (2026-12-02).
import { describe, it, expect } from 'vitest';
import { ajusteInicial, conBorrador } from '@nucleo/utils/cargaDeCompra';

const renglon = (f) => ({ cantidad: 1, factor_proveedor: f, lote: null, vence: null });

describe('conBorrador', () => {
    it('lo tecleado contra la MISMA propuesta se respeta', () => {
        const guardado = { ...ajusteInicial(renglon(480)), factor: '500', cargar: '500' };
        expect(conBorrador(ajusteInicial(renglon(480)), guardado)).toMatchObject({ factor: '500', cargar: '500' });
    });
    it('Erica del Carmen: probado con 1, la propuesta ahora dice 480 → manda 480', () => {
        const guardado = { ...ajusteInicial(renglon(425)), factor: '1', cargar: '1' };
        const r = conBorrador(ajusteInicial(renglon(480)), guardado);
        expect(r.factor).toBe('480');
        expect(r.cargar).toBeUndefined();
    });
    it('un borrador de antes del campo `propuesto` no le gana a la propuesta', () => {
        const r = conBorrador(ajusteInicial(renglon(480)), { factor: '1', cargar: '1', lote: '6147', vence: '2029-05' });
        expect(r).toMatchObject({ factor: '480', lote: '6147', vence: '2029-05' });
        expect(r.cargar).toBeUndefined();
    });
});

import { bonificacionDeCarga, faltaDelRenglon } from '@nucleo/utils/cargaDeCompra';

describe('bonificacionDeCarga', () => {
    const sug = { product_id: 2812, producto: 'ELECTROLIT MORA AZUL 625 ML', codigo_proveedor: '021217', descripcion: 'PROMOCIONAL ELECTROLIT MORA AZUL 625ML' };
    it('Steiner $2,421.21: 108 entre las dos, la otra trae 62 → 46 por llegar', () => {
        expect(bonificacionDeCarga(sug, '46')).toEqual({ product_id: 2812, unidades: 46, codigo_proveedor: '021217', descripcion: 'PROMOCIONAL ELECTROLIT MORA AZUL 625ML', vence: null });
        expect(bonificacionDeCarga(sug, '46', '2028-07').vence).toBe('2028-07');
    });
    it('vacío, 0, partido o sin sugerencia: no hay bonificación', () => {
        expect(bonificacionDeCarga(sug, '')).toBeNull();
        expect(bonificacionDeCarga(sug, '0')).toBeNull();
        expect(bonificacionDeCarga(sug, '4.5')).toBeNull();
        expect(bonificacionDeCarga(null, '46')).toBeNull();
    });
});

import { bonificacionEsperada } from '../../supabase/functions/_shared/compraSobre.ts';

describe('bonificacionEsperada', () => {
    it('Steiner: 108 por cada 1,200; una compra que vino corta no cambia la regla', () => {
        const h = [{ pagadas: 1200, regalo: 62 }, { pagadas: 1200, regalo: 108 }];
        expect(bonificacionEsperada(h, 1200).esperada).toBe(108);
        expect(bonificacionEsperada(h, 2400).esperada).toBe(216);
        expect(bonificacionEsperada(h, 1100).esperada).toBe(0);
        expect(bonificacionEsperada([{ pagadas: 50, regalo: 0 }], 1200)).toBeNull();
    });
});

describe('el lote sólo se pide en un regulado', () => {
    const aj = { lote: '', vence: '2028-07' };
    it('Electrolit no lo pide; un regulado o uno sin dato sí', () => {
        expect(faltaDelRenglon({ producto_id: 1, seguro: true, regulado: false }, aj, true).sin_lote).toBe(false);
        expect(faltaDelRenglon({ producto_id: 1, seguro: true, regulado: true }, aj, true).sin_lote).toBe(true);
        expect(faltaDelRenglon({ producto_id: 1, seguro: true }, aj, true).sin_lote).toBe(true);
    });
    it('manda el producto elegido, no el propuesto', () => {
        expect(faltaDelRenglon({ producto_id: 1, regulado: false }, aj, true, { product_id: 2, regulado: true }).sin_lote).toBe(true);
    });
});
