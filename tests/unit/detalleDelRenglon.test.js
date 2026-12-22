import { describe, it, expect } from 'vitest';
import {
    detalleDelRenglon, nombreDelRenglon, textoDelRenglon, pctContraRegular, precioConPct, nivelDelAlta, problemaDelNivel, problemaDelCodigo, preciosDelAlta,
    preciosDePresentacion, preciosVistosDePresentacion, problemaDePresentacion, presentacionesParaEnviar,
    problemaDelNombre, pareceElMismoProducto,
} from '@nucleo/utils/cargaDeCompra.js';

// La descripción de la factura trae el lote pegado al nombre (usuario,
// 2026-12-19: se leía «CAPSULASLOTE: …» en el alta de un producto nuevo).
describe('detalleDelRenglon', () => {
    it('lee lote, cantidad y vencimiento con salto escrito', () => {
        expect(detalleDelRenglon('PIERSAN|BETA-2-PAN AMP. N/D\\rLote: 05628 Cant.: 70. Fecha Exp.: 01/05/2031'))
            .toEqual({ lote: '05628', cantidad: '70', vence: '01/05/2031' });
    });
    it('lee el lote aunque venga pegado al nombre', () => {
        expect(detalleDelRenglon('OMEPRAZOL 20MG X 30 CAPSULASLOTE: A123 CANT.: 12 FECHA EXP.: 03/2028'))
            .toEqual({ lote: 'A123', cantidad: '12', vence: '03/2028' });
    });
    it('sin detalle, todo null', () => {
        expect(detalleDelRenglon('LORATADINA 10MG X 10')).toEqual({ lote: null, cantidad: null, vence: null });
        expect(detalleDelRenglon(null)).toEqual({ lote: null, cantidad: null, vence: null });
    });
});

describe('el nombre limpio', () => {
    it('corta el lote pegado', () => {
        expect(nombreDelRenglon('OMEPRAZOL 20MG X 30 CAPSULASLOTE: A123 CANT.: 12')).toBe('OMEPRAZOL 20MG X 30 CAPSULAS');
        expect(textoDelRenglon('OMEPRAZOL 20MG X 30 CAPSULASLOTE: A123')).toBe('OMEPRAZOL 20MG X 30 CAPSULAS');
    });
    it('«LABORATORIO|PRODUCTO»: el nombre es el producto, no el laboratorio', () => {
        expect(nombreDelRenglon('Bayer|Cardioaspirina x 30 Tabletas')).toBe('CARDIOASPIRINA X 30 TABLETAS');
        expect(nombreDelRenglon('loratadina  10mg')).toBe('LORATADINA 10MG');
        expect(nombreDelRenglon('PIERSAN|BETA-2-PAN AMP. N/D')).toBe('BETA-2-PAN AMP. N/D');
    });
    it('«PRODUCTO | (R)»: la marca registrada no es el nombre', () => {
        expect(nombreDelRenglon('CIPROP FORTE X 240 ML | (R)')).toBe('CIPROP FORTE X 240 ML');
        expect(nombreDelRenglon('CIPROP FORTE X 240 ML | (R) (A)')).toBe('CIPROP FORTE X 240 ML');
    });
    it('no deja un nombre igual al laboratorio o al proveedor', () => {
        expect(problemaDelNombre('BAYER', { laboratorio: 'Bayer', proveedor: 'COFARSAL' })).toMatch(/laboratorio/);
        expect(problemaDelNombre('cofarsal', { laboratorio: 'Bayer', proveedor: 'COFARSAL' })).toMatch(/proveedor/);
        expect(problemaDelNombre('CARDIOASPIRINA X 30', { laboratorio: 'Bayer' })).toBeNull();
        expect(problemaDelNombre('(R)')).toMatch(/completo/);
    });
    it('reconoce el mismo producto con otro empaque', () => {
        expect(pareceElMismoProducto('CARDIOASPIRINA X 30 TABLETAS', 'Cardioaspirina Bote x 30 Tabletas')).toBe(true);
        expect(pareceElMismoProducto('CARDIOASPIRINA X 30 TABLETAS', 'Cardioaspirina x 100 Tabletas')).toBe(false);
        expect(pareceElMismoProducto('ACETAMINOFEN 500 MG X 100', 'ACETAMINOFEN 100 MG X 500')).toBe(false);
    });
});
describe('precios del alta contra el Regular', () => {
    it('precio y % se derivan uno del otro', () => {
        expect(pctContraRegular(9, 10)).toBe(10);
        expect(precioConPct(10, 15)).toBe(8.5);
        // Al múltiplo de 5 centavos de arriba, como el sistema: 31.08 − 10 % = 27.972 → 28.00.
        expect(precioConPct(31.08, 10)).toBe(28);
        expect(precioConPct(31.1, 15)).toBe(26.45);
        expect(nivelDelAlta({ valor: '8.5', por: 'precio' }, 10)).toEqual({ precio: 8.5, pct: 15 });
        expect(nivelDelAlta({ valor: '20', por: 'pct' }, 12.5)).toEqual({ precio: 10, pct: 20 });
    });
    it('el redondeo no pasa del Regular (31.08)', () => {
        expect(precioConPct(31.08, 0)).toBe(31.08);
        expect(problemaDelNivel({ valor: '0', por: 'pct' }, 31.08)).toBeNull();
        const { precios } = preciosDelAlta({ regular: 31.08, propuesta: [32.05, 32.05, 32, 28.2, 0, 27.25, 0.01], niveles: { 2: { valor: '0', por: 'pct' } } });
        expect(precios).toEqual([31.08, 31.08, 31.08, 27.35, 0, 26.45, 0.01]);
        expect(preciosDePresentacion({ idPp: 3, unidades: 10, regular: '300.02' }, precios).every((p) => p <= 300.02)).toBe(true);
    });
    it('un nivel más caro que el Regular no pasa; vacío es «no se usa»', () => {
        expect(problemaDelNivel({ valor: '11', por: 'precio' }, 10)).toMatch(/caro/);
        expect(problemaDelNivel({ valor: '', por: 'precio' }, 10)).toBeNull();
        expect(problemaDelNivel({ valor: '-5', por: 'pct' }, 10)).toMatch(/caro/);
        expect(problemaDelNivel({ valor: '120', por: 'pct' }, 10)).toMatch(/negativo/);
        expect(problemaDelNivel({ valor: '10', por: 'pct' }, 10)).toBeNull();
    });
    it('códigos de barras', () => {
        expect(problemaDelCodigo('7401234567890', [])).toBeNull();
        expect(problemaDelCodigo('123', [])).toMatch(/dígitos/);
        expect(problemaDelCodigo('7401234567890', ['7401234567890'])).toMatch(/Ya está/);
        expect(problemaDelCodigo('7401234567890', ['11111111', '22222222', '33333333', '44444444'])).toMatch(/máximo/);
    });
    it('arma los 7 precios y los 7 %: lo editado, y el resto sigue al Regular', () => {
        const r = preciosDelAlta({
            regular: 10, propuesta: [8, 7, 6, 5, 4, 3, 0.01], descuentosModelo: [0, 1, 2, 3, 4, 5, 6],
            niveles: { 1: { valor: '10', por: 'pct' }, 2: { valor: '8', por: 'precio' }, 3: { valor: '', por: 'precio' }, 4: { valor: '50', por: 'pct' } },
        });
        // Premium 3 de un Regular propuesto de 8 → 3.75 con Regular 10; el $0.01 se queda.
        expect(r.precios).toEqual([10, 9, 8, 0, 5, 3.75, 0.01]);
        expect(r.descuentos).toEqual([0, 10, 20, 0, 50, 5, 6]);
        expect(preciosDelAlta({ regular: 0, propuesta: [1] }).precios).toBeNull();
    });
});

describe('otras presentaciones', () => {
    const unidad = [1, 0.9, 0.8, 0.5, 0, 0.75, 0.01];
    it('sin tocar nada, no manda precios y muestra la unidad × factor', () => {
        expect(preciosDePresentacion({ idPp: 3, unidades: 10 }, unidad)).toBeNull();
        expect(preciosVistosDePresentacion({ idPp: 3, unidades: 10 }, unidad)).toEqual([10, 9, 8, 5, 0, 7.5, 0.01]);
        expect(presentacionesParaEnviar([{ idPp: '3', unidades: '10', barcode: '' }], unidad)).toEqual([{ idPp: 3, unidades: 10 }]);
    });
    it('con el Regular tecleado, los niveles siguen el % de la unidad', () => {
        // Premium 0.75 de una unidad de 1 = 25 % menos → 6.75 con Regular 9 (no 7.5, que es unidad × factor).
        expect(preciosDePresentacion({ idPp: 3, unidades: 10, regular: '9' }, unidad)).toEqual([9, 8.1, 7.2, 4.5, 0, 6.75, 0.01]);
        // Regular por debajo de unidad × factor: el Premium no queda por encima.
        const p = preciosDePresentacion({ idPp: 3, unidades: 10, regular: '7' }, unidad);
        expect(p[5]).toBeLessThanOrEqual(p[0]);
        expect(preciosVistosDePresentacion({ idPp: 3, unidades: 10 }, [1, 0.9, 0.8, 0.5, 0, 0.75, 0.05])[6]).toBe(0.05);
        expect(preciosDePresentacion({ idPp: 3, unidades: 10, regular: '9', niveles: { 1: { valor: '8.5', por: 'precio' } } }, unidad)[1]).toBe(8.5);
    });
    it('valida tipo, factor y código', () => {
        const a = { idPp: 3, unidades: 10 }; const b = { idPp: 3, unidades: 20 }; const c = { idPp: 4, unidades: 10 };
        expect(problemaDePresentacion({ unidades: 10 })).toMatch(/tipo/);
        expect(problemaDePresentacion({ idPp: 3, unidades: 1 })).toMatch(/factor/);
        expect(problemaDePresentacion(b, [a, b])).toMatch(/tipo ya/);
        expect(problemaDePresentacion(c, [a, c])).toMatch(/factor ya/);
        expect(problemaDePresentacion({ idPp: 5, unidades: 30, barcode: '7401234567890' }, [], ['7401234567890'])).toMatch(/código ya/);
        expect(problemaDePresentacion(a, [a])).toBeNull();
    });
});
