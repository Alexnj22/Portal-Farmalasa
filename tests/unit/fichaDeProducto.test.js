import { describe, expect, it } from 'vitest';
import { PRODUCTO_NUEVO, cambiarPresentacion, listasBajoCosto, precioDeLista, salviEnProductoNuevo } from '@nucleo/utils/fichaDeProducto';

const base = (regla = {}, pres = {}) => ({
    ...PRODUCTO_NUEVO, nombre: 'AMIOCAR 12', laboratorio: '1', barcode: '7410003426425',
    regla: { ...PRODUCTO_NUEVO.regla, ...regla },
    presentaciones_nuevas: [{ id_presentacion: '1', descripcion: '1X1', unidades: '1', costo: '12', regular: '23', barcode: '', ...pres }],
});

describe('Salvi en la ficha de producto', () => {
    it('avisa la lista bajo el costo y propone el % más alto que deja ganancia', () => {
        const f = base({ descuento_1: '49' });
        const [l] = listasBajoCosto(f);
        expect(l.precio).toBe(11.75);
        expect(precioDeLista(23, l.tope)).toBeGreaterThan(12);
        expect(precioDeLista(23, l.tope + 1)).toBeLessThanOrEqual(12);
        const arreglado = { ...f, regla: salviEnProductoNuevo(f).arreglo.regla };
        expect(listasBajoCosto(arreglado)).toEqual([]);
    });
    it('dice lo que falta y frena', () => {
        const s = salviEnProductoNuevo(PRODUCTO_NUEVO);
        expect(s.frena).toBe(true);
        expect(s.texto).toBe('Falta el nombre, el laboratorio y el precio Regular.');
    });
    it('completo no frena', () => {
        expect(salviEnProductoNuevo(base())).toMatchObject({ estado: 'bien', frena: false });
        expect(salviEnProductoNuevo(base({}, { regular: '10' })).estado).toBe('aviso');
    });
    it('la descripción sigue a las unidades hasta que alguien la escribe', () => {
        expect(cambiarPresentacion({ descripcion: '1X1', unidades: '1' }, 'unidades', '10').descripcion).toBe('1X10');
        expect(cambiarPresentacion({ descripcion: 'BLISTER', unidades: '1' }, 'unidades', '10').descripcion).toBe('BLISTER');
    });
});
