// Cuando sube el costo, el portal informa y no propone subir el Regular: es el
// precio impreso en la caja (usuario, 2026-12-29). Y el margen cuenta el IVA.
import { describe, it, expect } from 'vitest';
import { costoConIva, documentoConIvaIncluido, factorDeIva } from '@nucleo/utils/costoConIva';
import { borradorDelAlta, costoDeLaRevision, margenDelAlta, textoDeCostoQueSube } from '@nucleo/utils/cargaDeCompra';

const fila = (linea = {}, resto = {}) => ({
    renglon: 0, linea: { bandera: 'PRODUCTO', compra: '11.00', venta: '20.00', exento: 0, ...linea },
    costo_anterior: 10, venta_anterior: 20, ...resto,
});

describe('costo con IVA', () => {
    it('suma el IVA al costo neto', () => {
        expect(costoConIva(10)).toBeCloseTo(11.3, 6);
        expect(factorDeIva()).toBeCloseTo(1.13, 6);
    });
    it('no lo suma a lo exento ni a lo que ya lo trae', () => {
        expect(costoConIva(10, { exento: true })).toBe(10);
        expect(costoConIva(10, { ivaIncluido: true })).toBe(10);
    });
    it('sin costo no inventa uno', () => {
        for (const c of [0, null, undefined, '', 'x']) expect(costoConIva(c)).toBeNull();
    });
    it('sólo el crédito fiscal separa el IVA', () => {
        expect(documentoConIvaIncluido('CCF')).toBe(false);
        expect(documentoConIvaIncluido('COF')).toBe(true);
        expect(documentoConIvaIncluido('FSE')).toBe(true);
        expect(documentoConIvaIncluido(null)).toBe(false);
    });
});

describe('el costo sube y el Regular sigue igual', () => {
    it('avisa con los márgenes con IVA y sin proponer un precio', () => {
        const c = costoDeLaRevision(fila());
        expect(c.sube).toBe(true);
        expect(c.margenAntes).toBeCloseTo(43.5, 6);
        expect(c.margen).toBeCloseTo(37.85, 6);
        expect(c).not.toHaveProperty('sugerida');
        const t = textoDeCostoQueSube(c);
        expect(t.costo).toBe('El costo con IVA sube 10.0 %, de $11.30 a $12.43.');
        expect(t.margen).toBe('El margen pasa de 44 % a 38 %.');
        expect(t.cierre).toBe('Si la caja trae otro precio impreso, escríbelo en Regular.');
        expect(t.alerta).toBeNull();
    });
    it('marca el margen sólo cuando queda bajo', () => {
        const t = textoDeCostoQueSube(costoDeLaRevision(fila({ compra: '16.00' })));
        // 15.80 con IVA deja 10.7 %: arriba del 10, sin marca.
        expect(costoDeLaRevision(fila({ compra: '15.80' })).alerta).toBeNull();
        expect(t.alerta.label).toBe('Margen bajo');
    });
    it('no avisa si el Regular cambió, si el costo no subió o si no hay con qué comparar', () => {
        expect(costoDeLaRevision(fila({ venta: '22.00' })).sube).toBe(false);
        expect(costoDeLaRevision(fila({ compra: '10.00' })).sube).toBe(false);
        expect(costoDeLaRevision(fila({ compra: '9.00' })).sube).toBe(false);
        expect(costoDeLaRevision(fila({}, { costo_anterior: null })).sube).toBe(false);
        expect(costoDeLaRevision(fila({}, { venta_anterior: null })).sube).toBe(false);
        expect(textoDeCostoQueSube(costoDeLaRevision(fila({ compra: '9.00' })))).toBeNull();
    });
    it('un exento no suma IVA', () => {
        const c = costoDeLaRevision(fila({ exento: 1 }));
        expect(c.margen).toBeCloseTo(45, 6);
        expect(c.margenAntes).toBeCloseTo(50, 6);
        expect(textoDeCostoQueSube(c).costo).toBe('El costo sube 10.0 %, de $10.00 a $11.00.');
    });
    it('una factura de consumidor final no lo suma dos veces', () => {
        // 11.30 con IVA es el mismo costo que 10 sin IVA: no subió.
        const c = costoDeLaRevision(fila({ compra: '11.30' }, { iva_incluido: true }));
        expect(c.cambio).toBeCloseTo(0, 6);
        expect(c.sube).toBe(false);
        expect(c.margen).toBeCloseTo(43.5, 6);
        // Los dos números a la vista van en la misma base.
        expect(c.antesIgual).toBeCloseTo(11.3, 6);
    });
});

describe('alta de un producto desde la compra', () => {
    const vacio = { nombre: 'NUEVO', barcode: '7410000000001', precio: '' };
    it('sin borrador arranca con el Regular vacío y su código en la lista', () => {
        expect(borradorDelAlta(null, vacio)).toMatchObject({ precio: '', barras: ['7410000000001'] });
    });
    it('un borrador de antes pierde el Regular calculado y conserva lo demás', () => {
        const f = borradorDelAlta({ f: { nombre: 'X', precio: '4.50', barras: ['1'] } }, vacio);
        expect(f).toMatchObject({ nombre: 'X', precio: '', barras: ['1'] });
    });
    it('el que escribió la persona se queda', () => {
        expect(borradorDelAlta({ escrito: true, f: { precio: '4.50', barras: [] } }, vacio).precio).toBe('4.50');
    });
    it('el margen cuenta el IVA, salvo exento o factura de consumidor final', () => {
        expect(margenDelAlta(10, 10.5)).toBe(-8);
        expect(margenDelAlta(10, 10.5, { tipoDte: '03' })).toBe(-8);
        expect(margenDelAlta(10, 20, { tipoDte: '01' })).toBe(50);
        expect(margenDelAlta(10, 20, { exento: true })).toBe(50);
        expect(margenDelAlta(10, 0)).toBeNull();
    });
});
