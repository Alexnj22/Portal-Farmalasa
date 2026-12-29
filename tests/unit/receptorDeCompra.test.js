import { describe, expect, it } from 'vitest';
import { esReceptorPropio } from '../../supabase/functions/_shared/receptorDeCompra.ts';

// Números inventados.
const sesion = { nit: '0000-111111-222-3', usuario: '01234567-8' };

describe('esReceptorPropio', () => {
    it('acepta el NIT, con o sin guiones', () => {
        expect(esReceptorPropio('0000-111111-222-3', sesion)).toBe(true);
        expect(esReceptorPropio('00001111112223', sesion)).toBe(true);
    });

    it('acepta el DUI, con o sin guion', () => {
        expect(esReceptorPropio('01234567-8', sesion)).toBe(true);
        expect(esReceptorPropio('012345678', sesion)).toBe(true);
    });

    it('acepta el DUI sin el cero inicial, también como número', () => {
        expect(esReceptorPropio('12345678', sesion)).toBe(true);
        expect(esReceptorPropio(12345678, sesion)).toBe(true);
        expect(esReceptorPropio('012345678', { ...sesion, usuario: '12345678' })).toBe(true);
    });

    it('rechaza a otro receptor', () => {
        expect(esReceptorPropio('00001111112224', sesion)).toBe(false);
        expect(esReceptorPropio('01234567-9', sesion)).toBe(false);
        expect(esReceptorPropio('112345678', sesion)).toBe(false);
        expect(esReceptorPropio('2345678', sesion)).toBe(false);
    });

    it('un dato vacío nunca coincide con otro vacío', () => {
        expect(esReceptorPropio('', { nit: '', usuario: '' })).toBe(false);
        expect(esReceptorPropio(null, { nit: null, usuario: null })).toBe(false);
        expect(esReceptorPropio('12345678', { nit: '', usuario: '' })).toBe(false);
    });
});
