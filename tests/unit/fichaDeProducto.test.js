import { describe, expect, it } from 'vitest';
import { conLoQueYaSeSabe, costoYaPuesto, repartirCosto, datosDeProductoNuevo, PRODUCTO_NUEVO, campoDeCosto, cambiarPresentacion, listasBajoCosto, precioDeLista, salviEnProductoNuevo } from '@nucleo/utils/fichaDeProducto';

const base = (regla = {}, pres = {}) => ({
    ...PRODUCTO_NUEVO, regulado: false, antibiotico: false, nombre: 'AMIOCAR 12', laboratorio: '1', barcode: '7410003426425',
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
        expect(s.texto).toBe('Falta el nombre, el laboratorio, el precio Regular, decir si lleva lote y decir si es bajo receta.');
    });
    it('lote y receta se contestan: sin respuesta no se crea, ni con otro aviso delante', () => {
        const f = base();
        expect(salviEnProductoNuevo({ ...f, regulado: null })).toMatchObject({ texto: 'Falta decir si lleva lote.', frena: true });
        expect(salviEnProductoNuevo({ ...f, antibiotico: null }).frena).toBe(true);
        const alCosto = salviEnProductoNuevo({ ...base({}, { regular: '10' }), antibiotico: null });
        expect(alCosto).toMatchObject({ estado: 'aviso', frena: true });
        expect(alCosto.texto).toContain('Falta decir si es bajo receta.');
        expect(salviEnProductoNuevo({ ...f, regulado: true, antibiotico: false }).frena).toBe(false);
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

describe('Lo que ya se sabe al crear', () => {
    it('pone nombre y costo sólo en lo vacío', () => {
        const f = conLoQueYaSeSabe(PRODUCTO_NUEVO, { nombre: 'jarabe de muestra', costo: 3.5 });
        expect(f.nombre).toBe('JARABE DE MUESTRA');
        expect(costoYaPuesto(f.presentaciones_nuevas[0])).toBe(true);
        const escrito = { ...PRODUCTO_NUEVO, nombre: 'OTRO', presentaciones_nuevas: [{ ...PRODUCTO_NUEVO.presentaciones_nuevas[0], costo: '9' }] };
        expect(conLoQueYaSeSabe(escrito, { nombre: 'X', costo: 3.5 })).toEqual(escrito);
        expect(conLoQueYaSeSabe(PRODUCTO_NUEVO, null)).toBe(PRODUCTO_NUEVO);
    });
    it('al corregir la primera, las demás la siguen; la escrita a mano no', () => {
        const [una] = conLoQueYaSeSabe(PRODUCTO_NUEVO, { nombre: 'X', costo: 3.5 }).presentaciones_nuevas;
        let p = repartirCosto([una, { ...una, unidades: '10', costo: '' }, { ...una, unidades: '5', costo: '' }]);
        const cambiar = (i, k, v) => { p = repartirCosto(p.map((x, j) => (j === i ? cambiarPresentacion(x, k, v) : x))); };
        cambiar(2, 'costo_puesto', false); cambiar(2, 'costo', '16');
        cambiar(0, 'costo_puesto', false); cambiar(0, 'costo', '5');
        expect(p.map((x) => x.costo)).toEqual(['5', '50', '16']);
        cambiar(0, 'costo', '');
        // Borrado, vale el de antes: no se queda sin costo.
        expect(p.map((x) => x.costo)).toEqual(['3.5', '35', '16']);
        cambiar(1, 'costo', '40'); cambiar(0, 'costo', '6');
        expect(p.map((x) => x.costo)).toEqual(['6', '40', '16']);
    });

    it('sin costo ya guardado, cada presentación se escribe aparte', () => {
        const [una] = PRODUCTO_NUEVO.presentaciones_nuevas;
        const p = [{ ...una, costo: '5' }, { ...una, unidades: '10', costo: '' }];
        expect(repartirCosto(p)).toEqual(p);
    });

    it('las demás presentaciones salen de la primera, y la marca no se manda', () => {
        const [una] = conLoQueYaSeSabe(PRODUCTO_NUEVO, { nombre: 'X', costo: 2 }).presentaciones_nuevas;
        const p = repartirCosto([una, { ...una, unidades: '10', costo: '' }, { ...una, unidades: '5', costo: '7', costo_puesto: false }]);
        expect(p.map((x) => x.costo)).toEqual(['2', '20', '7']);
        const d = datosDeProductoNuevo({ ...PRODUCTO_NUEVO, presentaciones_nuevas: p }).presentaciones_nuevas;
        expect(d.map((x) => x.costo)).toEqual([2, 20, 7]);
        expect(d.some((x) => 'costo_puesto' in x)).toBe(false);
    });
});

// La cuenta es la misma en la página y en la app: las dos escriben sobre lo que
// muestra `campoDeCosto`, tecla por tecla.
describe('«Cambiar» el costo que ya vino puesto', () => {
    const una = { unidades: '1', costo: '3.50', costo_puesto: true };
    const teclear = (p, t) => [...t].reduce((x, c) => cambiarPresentacion(x, 'costo', campoDeCosto(x).valor + c), p);
    const abierta = cambiarPresentacion(una, 'costo_puesto', false);

    it('abre vacío y lo escrito no se pega al de antes', () => {
        expect(costoYaPuesto(abierta)).toBe(false);
        expect(campoDeCosto(abierta)).toEqual({ valor: '', antes: '3.50' });
        const p = teclear(abierta, '4.5');
        expect(campoDeCosto(p).valor).toBe('4.5');
        expect(p.costo).toBe('4.5');
    });
    it('sin escribir nada, o si se borra lo escrito, queda el de antes', () => {
        expect(abierta.costo).toBe('3.50');
        const p = cambiarPresentacion(teclear(abierta, '9'), 'costo', '');
        expect(p.costo).toBe('3.50');
        expect(campoDeCosto(p).valor).toBe('');
    });
    it('las demás presentaciones siguen al costo nuevo, y al de antes si se borra', () => {
        const diez = { unidades: '10', costo: '35', costo_puesto: true };
        expect(repartirCosto([teclear(abierta, '4.5'), diez])[1].costo).toBe('45');
        expect(repartirCosto([cambiarPresentacion(teclear(abierta, '4.5'), 'costo', ''), diez])[1].costo).toBe('35');
    });
    it('las marcas de la pantalla no se mandan', () => {
        const [p] = datosDeProductoNuevo(base({}, teclear(abierta, '4.5'))).presentaciones_nuevas;
        expect(p.costo).toBe(4.5);
        expect(Object.keys(p).filter((k) => /_antes|_escrito|_puesto/.test(k))).toEqual([]);
    });
    it('sin costo puesto, el campo se escribe y se borra como siempre', () => {
        const p = cambiarPresentacion(teclear({ unidades: '1', costo: '' }, '2'), 'costo', '');
        expect(p.costo).toBe('');
    });
});
