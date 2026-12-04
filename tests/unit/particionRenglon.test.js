import { describe, it, expect } from 'vitest';
import { expandirRenglones, partirRenglon, reglaQueManda } from '../../supabase/functions/_shared/particionRenglon.ts';

const PACK = { codigo: '130129|7411200606795', descripcion: 'PACK OFF FAMILY 60 OZ + OFF SPRAY 177ML', cantidad: 1, precioUni: 64.86, montoDescu: 0, ventaGravada: 64.86, ventaExenta: 0, ventaNoSuj: 0, ivaItem: 0 };
const BABY = { codigo: '130176|7503051868122', descripcion: '20% FARM OFF BABY', cantidad: 6, precioUni: 2.97, ventaGravada: 17.82 };
const L = PACK.codigo;
const suma = (xs, c) => Math.round(xs.reduce((a, x) => a + Number(x[c] ?? 0), 0) * 100) / 100;

describe('partirRenglon', () => {
    it('un pack de dos productos: lo cargado en #5935, 9 y 9 a $3.6033', () => {
        const r = partirRenglon(PACK, [{ product_id: 1615, unidades: 9, porcentaje: 50 }, { product_id: 1617, unidades: 9, porcentaje: 50 }], L);
        expect(r.map(x => x.cantidad)).toEqual([9, 9]);
        expect(r[0].precioUni).toBeCloseTo(3.6033, 3);
        expect(suma(r, 'ventaGravada')).toBe(64.86);
    });
    it('el redondeo nunca cambia lo cobrado', () => {
        const it = { ...PACK, ventaGravada: 10, montoDescu: 0.01 };
        const p = [{ product_id: 1, unidades: 1, porcentaje: 33.33 }, { product_id: 2, unidades: 1, porcentaje: 33.33 }, { product_id: 3, unidades: 1, porcentaje: 33.34 }];
        const r = partirRenglon(it, p, L);
        expect(suma(r, 'ventaGravada')).toBe(10);
        expect(suma(r, 'montoDescu')).toBe(0.01);
    });
    it('«2 PACK» que se separa: un producto, el doble de unidades, medio costo', () => {
        const [x] = partirRenglon({ ...PACK, precioUni: 8.49, ventaGravada: 8.49 }, [{ product_id: 4621, unidades: 2, porcentaje: 100 }], L);
        expect(x.cantidad).toBe(2);
        expect(x.precioUni).toBeCloseTo(4.245, 4);
        expect(x.ventaGravada).toBe(8.49);
    });
    it('multiplica por lo facturado', () => {
        const r = partirRenglon({ ...PACK, cantidad: 3, ventaGravada: 30, precioUni: 10 }, [{ product_id: 1, unidades: 2, porcentaje: 100 }], L);
        expect(r[0].cantidad).toBe(6);
        expect(r[0].precioUni).toBe(5);
    });
});

describe('expandirRenglones', () => {
    const partes = [{ product_id: 1615, unidades: 9, porcentaje: 50 }, { product_id: 1617, unidades: 9, porcentaje: 50 }];
    it('sin regla no toca nada y la firma es vacía', () => {
        const items = [PACK, BABY];
        const r = expandirRenglones(items, ['ABC', BABY.codigo], [], 7);
        expect(r.items).toEqual(items);
        expect(r.firma).toBe('');
    });
    it('conserva el orden y marca cada parte', () => {
        const r = expandirRenglones([PACK, BABY], [L, BABY.codigo], [{ llave: L, document_id: null, partes }], 7);
        expect(r.items).toHaveLength(3);
        expect(r.items[0]._parte).toMatchObject({ product_id: 1615, indice: 1, total: 2 });
        expect(r.items[2]).toEqual(BABY);
        expect(r.firma).toContain('1615x9@50');
    });
    it('«dejar entero esta vez» le gana a lo recordado, sólo en esa factura', () => {
        const reglas = [{ llave: L, document_id: null, partes }, { llave: L, document_id: 7, partes: [] }];
        expect(expandirRenglones([PACK], [L], reglas, 7).items).toEqual([PACK]);
        expect(expandirRenglones([PACK], [L], reglas, 8).items).toHaveLength(2);
    });
    it('cambiar la regla cambia la firma (la carga vieja se rechaza)', () => {
        const a = expandirRenglones([PACK], [L], [{ llave: L, document_id: null, partes }], 7).firma;
        const b = expandirRenglones([PACK], [L], [{ llave: L, document_id: null, partes: [partes[0], { ...partes[1], unidades: 8 }] }], 7).firma;
        expect(a).not.toBe(b);
    });
    it('reglaQueManda: sin la de la factura, la general', () => {
        expect(reglaQueManda([{ llave: L, document_id: null, partes }], L, 9).partes).toBe(partes);
        expect(reglaQueManda([], L, 9)).toBe(null);
    });
});

describe('packPorConfirmar: un pack que cambió no se separa solo', () => {
    const partes = [{ product_id: 1615, unidades: 9, porcentaje: 50 }, { product_id: 1617, unidades: 9, porcentaje: 50 }];
    const regla = { llave: L, document_id: null, partes, descripcion: PACK.descripcion, precio: 64.86 };
    const ver = (it, reglas = [regla], doc = 7) => expandirRenglones([it], [it.codigo], reglas, doc).items;
    it('igual que la última vez: se separa solo', () => {
        expect(ver({ ...PACK, descripcion: 'PACK OFF FAMILY 60 OZ  + OFF SPRAY 177ML' })).toHaveLength(2);
        expect(ver({ ...PACK, precioUni: 66 })).toHaveLength(2);
    });
    it('mismo código y descripción a otro precio (era de 9+9, vino de 6+6): pregunta', () => {
        const r = ver({ ...PACK, precioUni: 44.07 });
        expect(r).toHaveLength(1);
        expect(r[0]._packPorConfirmar).toMatchObject({ cambios: ['precio'], precio_antes: 64.86 });
        expect(r[0]._packPorConfirmar.propuesta.map(x => x.unidades)).toEqual([6, 6]);
    });
    it('otro código de barras u otra descripción: pregunta', () => {
        expect(ver({ ...PACK, codigo: '130129|0000000000001' })[0]._packPorConfirmar.cambios).toEqual(['codigo']);
        expect(ver({ ...PACK, descripcion: 'PACK OFF KIDS' })[0]._packPorConfirmar.cambios).toEqual(['descripcion']);
    });
    it('lo decidido para esta factura manda, también «entero»', () => {
        const it2 = { ...PACK, precioUni: 44.07 };
        expect(ver(it2, [regla, { llave: L, document_id: 7, partes: [] }])).toEqual([it2]);
    });
    it('otro código de Diszasa y otros proveedores: nada', () => {
        expect(ver(BABY)).toEqual([BABY]);
        const otro = { ...PACK, codigo: 'ABC', precioUni: 1 };
        expect(ver(otro, [{ ...regla, llave: 'ABC' }])).toHaveLength(2);
    });
    it('una regla guardada sin precio ni descripción se aplica como antes', () => {
        expect(ver({ ...PACK, precioUni: 44.07 }, [{ llave: L, document_id: null, partes }])).toHaveLength(2);
    });
});

describe('un pack de Diszasa sin decidir pregunta', () => {
    const DOS = { codigo: '130170|7411200607136', descripcion: 'FARMA 2PACK OFF CREMA ALOE VERA200ML 1/1', cantidad: 3, precioUni: 8.6, ventaGravada: 25.8 };
    const ver = (it, reglas = []) => expandirRenglones([it], [it.codigo], reglas, 7).items;
    it('la factura 265155: el pack pregunta, los sueltos no', () => {
        expect(ver(DOS)[0]._packNuevo).toEqual({ unidades: 2 });
        expect(ver(BABY)).toEqual([BABY]);
    });
    it('dos productos distintos: no dice cuántos', () => {
        expect(ver({ ...PACK })[0]._packNuevo).toEqual({ unidades: null });
        expect(ver({ ...PACK, descripcion: '2PK FAR OFF FAMILY 6 OZ+KIDS CREMA 6/100' })[0]._packNuevo).toEqual({ unidades: null });
    });
    it('«se vende así» se recuerda, también con otras barras; con otra descripción vuelve a preguntar', () => {
        const asi = { llave: DOS.codigo, document_id: null, partes: [], descripcion: DOS.descripcion, precio: 8.6 };
        expect(ver(DOS, [asi])).toEqual([DOS]);
        const barras = { ...DOS, codigo: '130170|0000000000001' };
        expect(ver(barras, [asi])).toEqual([barras]);
        expect(ver({ ...DOS, descripcion: 'FARMA 3PACK OFF' }, [asi])[0]._packNuevo).toEqual({ unidades: 3 });
    });
    it('otro proveedor: su pack se vende entero y no pregunta', () => {
        const neuro = { codigo: '7501298224466', descripcion: 'P&G|NEUROBION 25,000 3 PACK x 3 Jga', cantidad: 10, precioUni: 9 };
        expect(ver(neuro)).toEqual([neuro]);
    });
});
