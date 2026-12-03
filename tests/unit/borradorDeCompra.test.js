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
    const sug = { product_id: 2812, producto: 'ELECTROLIT MORA AZUL 625 ML', trae: 0, falta: 108, por: 1200, regalo: 108 };
    const con62 = { ...sug, trae: 62, falta: 46 };
    const b = (x) => ({ estado: '', total: null, recibidas: '', vence: '2028-07', ...x });
    it('sin responder no se carga; «No trae» y sin sugerencia no agregan nada', () => {
        expect(bonificacionDeCarga(sug, b()).falta).toBeTruthy();
        expect(bonificacionDeCarga(sug, b({ estado: 'no' }))).toEqual({ falta: null, carga: null });
        expect(bonificacionDeCarga(null, b())).toEqual({ falta: null, carga: null });
    });
    it('completa: entran las 108 (o las 46 que la factura no trae) sin pendiente', () => {
        expect(bonificacionDeCarga(sug, b({ estado: 'completa' })).carga).toMatchObject({ unidades: 108, llegaron: null });
        expect(bonificacionDeCarga(con62, b({ estado: 'completa' })).carga).toMatchObject({ unidades: 46, llegaron: null });
    });
    it('pendiente: lo recibido se cuenta sobre el total del pedido', () => {
        expect(bonificacionDeCarga(sug, b({ estado: 'pendiente', recibidas: '0' })).carga).toMatchObject({ unidades: 108, llegaron: 0 });
        expect(bonificacionDeCarga(sug, b({ estado: 'pendiente', recibidas: '60' })).carga).toMatchObject({ unidades: 108, llegaron: 60 });
        expect(bonificacionDeCarga(con62, b({ estado: 'pendiente', recibidas: '62' })).carga).toMatchObject({ unidades: 46, llegaron: 0 });
        for (const recibidas of ['', '108', '50']) expect(bonificacionDeCarga(con62, b({ estado: 'pendiente', recibidas })).carga).toBeNull();
    });
    it('no llegó: entran las 108 (bajan el costo) y quedan todas por llegar', () => {
        expect(bonificacionDeCarga(sug, b({ estado: 'ninguna' })).carga).toMatchObject({ unidades: 108, llegaron: 0 });
        expect(bonificacionDeCarga(con62, b({ estado: 'ninguna' })).carga).toMatchObject({ unidades: 46, llegaron: 0 });
    });
    it('lo que no ha llegado no pide vencimiento; lo recibido sí, en una o varias fechas', () => {
        expect(bonificacionDeCarga(sug, b({ estado: 'ninguna', vence: '' })).carga).toMatchObject({ llegaron: 0, recibidos: [] });
        expect(bonificacionDeCarga(con62, b({ estado: 'pendiente', recibidas: '62', vence: '' })).carga).toMatchObject({ llegaron: 0, recibidos: [] });
        expect(bonificacionDeCarga(sug, b({ estado: 'pendiente', recibidas: '60', otros: [{ unidades: '20', vence: '2027-03' }] })).carga.recibidos)
            .toEqual([{ unidades: 40, vence: '2028-07' }, { unidades: 20, vence: '2027-03' }]);
        expect(bonificacionDeCarga(sug, b({ estado: 'completa', otros: [{ unidades: '108', vence: '2027-03' }] })).carga).toBeNull();
    });
    it('sin vencimiento no se carga', () => {
        expect(bonificacionDeCarga(sug, b({ estado: 'completa', vence: '' })).falta).toMatch(/vence/);
    });
});

import { bonificacionEsperada, vencesDeBonificacion } from '../../supabase/functions/_shared/compraSobre.ts';

describe('bonificacionEsperada', () => {
    it('Steiner: 108 por cada 1,200; una compra que vino corta no cambia la regla', () => {
        const h = [{ pagadas: 1200, regalo: 62 }, { pagadas: 1200, regalo: 108 }];
        expect(bonificacionEsperada(h, 1200).esperada).toBe(108);
        expect(bonificacionEsperada(h, 2400).esperada).toBe(216);
        expect(bonificacionEsperada(h, 1100).esperada).toBe(0);
        expect(bonificacionEsperada([{ pagadas: 50, regalo: 0 }, { pagadas: 35, regalo: 1 }], 1200)).toBeNull();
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

describe('vencesDeBonificacion (servidor)', () => {
    it('no llegó nada: todo con el provisional', () => {
        expect(vencesDeBonificacion(108, 0, [], '2029-05-01')).toEqual({ vence: '2029-05', lotes: null, problema: null });
    });
    it('una parte: lo que falta va con el más próximo de lo recibido y todo suma 108', () => {
        const r = vencesDeBonificacion(108, 60, [{ unidades: 40, vence: '2028-07' }, { unidades: 20, vence: '2027-03' }], null);
        expect(r.vence).toBe('2027-03');
        expect(r.lotes).toEqual([{ lote: null, vence: '2027-03', unidades: 68 }, { lote: null, vence: '2028-07', unidades: 40 }]);
    });
    it('completa exige el vencimiento y que cuadre', () => {
        expect(vencesDeBonificacion(108, null, [], null).problema).toBeTruthy();
        expect(vencesDeBonificacion(108, null, [{ unidades: 100, vence: '2028-07' }], null).problema).toMatch(/suman 100/);
    });
});
