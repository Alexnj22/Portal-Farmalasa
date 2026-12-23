import { describe, expect, it } from 'vitest';
import { preciosTrasCompra } from '../../supabase/functions/_shared/preciosDeCompra.ts';

const pres = (id, vineta, d, v, c, m, extra = {}) => ({
    id_presentacion: id, descripcion: `P${id}`, factor: 1, costo: 3.1248,
    precios: { vineta, descuento_1: d, vip: v, clinica: c, mayoreo: m, premium: 3.88, precio_7: 0.01 }, ...extra,
});
const REGLA = { descuento_1: 18, vip: 22, clinica: 25, mayoreo: 30, premium: 25 };
const base = (x = {}) => ({
    product_id: 3689, nombre: 'ULTRA DOCEPLEX', regla: REGLA, costoUnidad: null,
    presentaciones: [pres(9, 7.51, 6.2, 5.9, 5.65, 5.3)], regulares: new Map([[9, 9.75]]), ...x,
});
const despues = (r, i = 0) => r.presentaciones[i].precios.map(p => p.despues);

describe('los precios cuando una compra cambia el Regular', () => {
    it('Ultra Doceplex de 7.51 a 9.75: los cuatro que aprobó el usuario', () => {
        const r = preciosTrasCompra(base());
        expect(r.estado).toBe('recalcula');
        expect(despues(r)).toEqual([8, 7.65, 7.35, 6.85]);
        expect(r.cambios).toHaveLength(4);
        expect(r.cambios.some(c => c.lista === 'premium' || c.lista === 'vineta')).toBe(false);
    });
    it('alcanza a las otras presentaciones, cada una sobre SU Regular', () => {
        const r = preciosTrasCompra(base({ presentaciones: [pres(9, 7.51, 6.2, 5.9, 5.65, 5.3), pres(38, 10, 1, 1, 1, 1, { factor: 10 })] }));
        expect(despues(r, 1)).toEqual([8.2, 7.8, 7.5, 7]);
    });
    it('a la otra del mismo tamaño no la toca', () => {
        const r = preciosTrasCompra(base({ presentaciones: [pres(9, 7.51, 6.2, 5.9, 5.65, 5.3), pres(38, 7.51, 6.2, 5.9, 5.65, 5.3)], costoUnidad: 6 }));
        expect(despues(r, 1)).toEqual([6.2, 5.9, 5.65, 5.3]);
        expect(r.cambios.every(c => c.id_presentacion === 9)).toBe(true);
        expect(r.avisos).toEqual([]);
    });
    it('una nueva más barata y sin porcentaje no nace con un precio sobre su Regular', () => {
        const r = preciosTrasCompra(base({ regla: {}, regulares: new Map([[9, 6]]), nuevas: new Set([9]) }));
        expect(despues(r)).toEqual([6, 5.9, 5.65, 5.3]);
    });
    it('sin porcentajes no inventa', () => {
        const r = preciosTrasCompra(base({ regla: {} }));
        expect(r.estado).toBe('sin_porcentaje');
        expect(r.cambios).toEqual([]);
        expect(r.avisos[0]).toMatch(/No tiene porcentajes/);
    });
    it('con un porcentaje que falta, sólo ése se queda y se dice', () => {
        const r = preciosTrasCompra(base({ regla: { ...REGLA, descuento_1: null } }));
        expect(despues(r)).toEqual([6.2, 7.65, 7.35, 6.85]);
        expect(r.avisos.join()).toMatch(/Público/);
    });
    it('promoción con precio fijo: no se tocan', () => {
        const r = preciosTrasCompra(base({ fijo: true }));
        expect(r.estado).toBe('promocion');
        expect(r.cambios).toEqual([]);
    });
    it('marca la presentación que se crea', () => {
        const r = preciosTrasCompra(base({ nuevas: new Set([9]) }));
        expect(r.presentaciones[0].nueva).toBe(true);
    });
    it('no escribe un precio bajo el costo NUEVO, y los demás sí', () => {
        const r = preciosTrasCompra(base({ costoUnidad: 7 }));
        expect(despues(r)).toEqual([8, 7.65, 7.35, 5.3]);
        expect(r.avisos.join()).toMatch(/Mayoreo Plus.*bajo el costo/);
    });
    it('el costo nuevo se lleva al tamaño de cada presentación', () => {
        const r = preciosTrasCompra(base({ costoUnidad: 7, presentaciones: [pres(168, 100, 1, 1, 1, 1, { factor: 10 })], regulares: new Map() }));
        expect(despues(r)).toEqual([82, 78, 75, 70]);
    });
    it('ninguno pasa del Regular por el redondeo a 5 centavos', () => {
        const r = preciosTrasCompra(base({ regla: { descuento_1: 1 }, costoUnidad: 0.1, regulares: new Map([[9, 1.03]]) }));
        expect(despues(r)[0]).toBe(1.03);
    });
    it('lo que ya está bien no genera cambios', () => {
        const r = preciosTrasCompra(base({ presentaciones: [pres(9, 9.75, 8, 7.65, 7.35, 6.85)] }));
        expect(r.estado).toBe('sin_cambios');
    });
});
