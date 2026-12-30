import { describe, expect, it } from 'vitest';
import { COLUMNAS_DE_PRECIO, conPremiumGuardado, nivelesVisibles } from '@nucleo/utils/preciosDeProducto';

describe('preciosDeProducto', () => {
    it('hasta el tope del cargo, incluido', () => {
        expect(nivelesVisibles('vip').map((n) => n.key)).toEqual(['vineta', 'descuento_1', 'vip']);
    });
    it('sin tope, o con un tope que no es nivel, todos', () => {
        expect(nivelesVisibles(null).length).toBe(7);
        expect(nivelesVisibles('inventado').length).toBe(7);
    });
    it('las columnas para el select', () => {
        expect(COLUMNAS_DE_PRECIO).toBe('vineta, descuento_1, vip, clinica, mayoreo, premium, precio_7');
    });
    it('guardar un precio no borra el % de Premium, que no se muestra', () => {
        const regla = { vip: '10' };
        expect(conPremiumGuardado(regla, undefined, { premium: 12 })).toEqual({ vip: '10', premium: 12 });
        expect(conPremiumGuardado(regla, { premium: null }, { premium: 0 })).toEqual({ vip: '10', premium: 0 });
        expect(conPremiumGuardado(regla, { premium: 5 }, { premium: 12 }).premium).toBe(5);
        expect(conPremiumGuardado(regla, null, {})).toBe(regla);
    });
});
