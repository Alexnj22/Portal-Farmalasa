import { describe, expect, it } from 'vitest';
import { recetaAlCorregir,
    armarVenta, cierreAlFacturar, clienteDeLaVenta, codigoDeVendedor, notaDeLaVenta, puedeEnviarPreventa, textoDePreventa,
} from '@nucleo/utils/preventa';

const base = {
    codigo: 'R-000013', documento: 'consumidor_final', pagado: 0, falta_pagar: 31.8,
    cliente: { erp_id: '6317', name: 'JUAN PEREZ' }, vendedor: { code: '303', role_id: 30 },
    renglones: [{ reserva_id: 13, producto_id: 5021, nombre: 'UROLITINA', cantidad: 1, factor: 1, precio_unitario: 31.8, precio_normal: 31.8 }],
};

describe('preventa — el vendedor', () => {
    it('firma con su código', () => expect(codigoDeVendedor({ code: '303', role_id: 30 })).toBe('303'));
    it('los cuatro cargos de administración firman con 1000', () => {
        for (const role_id of [2, 3, 11, 13]) expect(codigoDeVendedor({ code: '71020', role_id })).toBe('1000');
    });
    it('sin código numérico no hay vendedor', () => expect(codigoDeVendedor({ code: '', role_id: 30 })).toBeNull());
});

describe('preventa — el cliente', () => {
    it('va el real con nombre ASCII', () => expect(clienteDeLaVenta({ erp_id: '6317', name: 'JUAN PEREZ' })).toEqual({ id: '6317', generico: false, motivo: null }));
    it('una Ñ o una tilde va con su número (desde 2026-11-17)', () => {
        expect(clienteDeLaVenta({ erp_id: '6317', name: 'EDWIN NUÑEZ' })).toMatchObject({ id: '6317', generico: false });
        expect(clienteDeLaVenta({ erp_id: '6317', name: 'JOSÉ PÉREZ' }).generico).toBe(false);
    });
    it('sin ficha en la caja, cliente frecuente', () => expect(clienteDeLaVenta({ erp_id: null, name: 'ANA' }).motivo).toBe('sin_ficha_en_caja'));
});

describe('preventa — la venta', () => {
    it('arma renglones, total y nota', () => {
        const v = armarVenta(base);
        expect(v.vendedor).toBe('303');
        expect(v.total).toBe(31.8);
        expect(v.renglones[0]).toMatchObject({ producto_id: 5021, cantidad: 1, precio: 31.8, subtotal: 31.8 });
        expect(v.nota).toBe('RESERVA R-000013');
    });
    it('el copago de un convenio viaja como el descuento, sin puntos', () => {
        const v = armarVenta({ ...base, pago: 'credito', copago: { pct: 20, monto: 6.36 }, asegurado: { id: 9, name: 'ANA' } });
        expect(v.puntos).toBe(0);
        expect(v.descuento_puntos).toBe(6.36);
        expect(v.total).toBe(25.44);
        expect(v.copago).toEqual({ pct: 20, monto: 6.36 });
        expect(v.asegurado).toEqual({ id: 9, name: 'ANA' });
    });
    it('el convenio con tope va completo: recuerda lo que cubre y a la persona', () => {
        const v = armarVenta({ ...base, pago: 'credito', convenio: { cubre: 30, tope: 30, paga_persona: 1.8 }, asegurado: { id: 9, name: 'ANA' } });
        expect(v.descuento_puntos).toBe(0);
        expect(v.total).toBe(31.8);
        expect(v.convenio).toEqual({ cubre: 30, paga_persona: 1.8 });
        expect(v.asegurado).toEqual({ id: 9, name: 'ANA' });
        expect(v.copago).toBeUndefined();
    });
    it('sin copago ni puntos no hay descuento', () => {
        const v = armarVenta(base);
        expect(v.descuento_puntos).toBe(0);
        expect(v.copago).toBeUndefined();
    });
    it('con cliente genérico, la nota lleva el nombre en ASCII', () => {
        const v = armarVenta({ ...base, cliente: { erp_id: null, name: 'EDWIN ALEXANDER NUÑEZ JOYA' } });
        expect(v.nota).toBe('RESERVA R-000013 - EDWIN NUNEZ');
        expect(/^[\x20-\x7e]*$/.test(v.nota)).toBe(true);
    });
    it('lo pagado viaja en la nota para no cobrarlo dos veces', () => {
        expect(notaDeLaVenta({ codigo: 'R-1', cliente: { generico: false }, pagado: 15.9, faltaPagar: 15.9 }))
            .toBe('RESERVA R-1 - PAGADO $15.90 FALTA $15.90');
    });
    it('rechaza un renglón sin producto o sin precio', () => {
        expect(() => armarVenta({ ...base, renglones: [{ ...base.renglones[0], producto_id: -1 }] })).toThrow();
        expect(() => armarVenta({ ...base, renglones: [{ ...base.renglones[0], precio_unitario: 0 }] })).toThrow();
    });
});

describe('preventa — la pantalla', () => {
    it('se envía desde pendiente o lista, una sola vez', () => {
        expect(puedeEnviarPreventa({ estado: 'lista' })).toBe(true);
        expect(puedeEnviarPreventa({ estado: 'lista', preventa_estado: 'viva' })).toBe(false);
        expect(puedeEnviarPreventa({ estado: 'lista', preventa_estado: 'fallida' })).toBe(true);
        expect(puedeEnviarPreventa({ estado: 'en_revision' })).toBe(false);
        expect(puedeEnviarPreventa({ estado: 'lista', preventa_estado: 'facturada' })).toBe(false);
        expect(puedeEnviarPreventa({ estado: 'pendiente', origen: 'app', bajo_receta: true, receta_estado: 'pendiente' })).toBe(false);
    });
    it('dice en qué quedó', () => {
        expect(textoDePreventa({ preventa_estado: 'viva', preventa_ref: '32' })).toBe('Preventa #32 en caja');
        expect(textoDePreventa({ preventa_estado: 'fallida' })).toBe('');
        expect(textoDePreventa({ estado: 'lista', preventa_estado: 'facturada', factura: '53' })).toBe('Facturada · 53 · termínala con «Retirar»');
        expect(textoDePreventa({ estado: 'retirada', preventa_estado: 'facturada', factura: '53' })).toBe('Facturada · 53');
    });
});

describe('cierreAlFacturar', () => {
    it('con anticipo dice que se aplica solo', () => {
        expect(cierreAlFacturar({ externo_id: '1' }, [{ anticipo: 3 }])).toBe('Al facturarla, se aplica el anticipo y la reserva se cierra sola.');
        expect(cierreAlFacturar({ externo_id: '1' }, [{ anticipo: 0 }])).toBe('Al facturarla, la reserva se cierra sola.');
        expect(cierreAlFacturar({}, [{ anticipo: 3 }])).toBe('Al facturarla, ciérrala con «Retirar».');
    });
});

describe('el médico y el beneficiario al corregir', () => {
    const previa = { customer_id: 50, medico_id: 7, beneficiario_id: 3, venta: { asegurado: { id: 90 } } };
    it('la pantalla no los manda: la venta los conserva', () => {
        expect(recetaAlCorregir(previa, { customer_id: 50, asegurado_id: 90 })).toEqual({ medico_id: 7, beneficiario_id: 3 });
    });
    it('si vienen, valen los nuevos', () => {
        expect(recetaAlCorregir(previa, { customer_id: 50, asegurado_id: 90, medico_id: 8, beneficiario_id: 4 })).toEqual({ medico_id: 8, beneficiario_id: 4 });
    });
    it('otra persona u otro convenio: el beneficiario no pasa', () => {
        expect(recetaAlCorregir(previa, { customer_id: 50, asegurado_id: 91 }).beneficiario_id).toBeNull();
        expect(recetaAlCorregir(previa, { customer_id: 51, asegurado_id: 90 }).beneficiario_id).toBeNull();
        expect(recetaAlCorregir(previa, { customer_id: 50 })).toEqual({ medico_id: 7, beneficiario_id: null });
    });
    it('una venta nueva no trae nada', () => {
        expect(recetaAlCorregir(null, {})).toEqual({ medico_id: null, beneficiario_id: null });
    });
});
