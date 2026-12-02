import { describe, it, expect } from 'vitest';
import { esCodigoDeBarras, loteValido } from '../../supabase/functions/_shared/loteVencimiento.ts';
import { lineaDelSobre } from '../../supabase/functions/_shared/compraSobre.ts';
import { loteEsCodigoDeBarras, faltaDelRenglon } from '@nucleo/utils/cargaDeCompra';

// Los cinco «lotes» que eran códigos de barras en las existencias (2026-12-02).
const CODIGOS = ['7410061200098', '7401010902330', '7401010901142', '7501299301203', '7410031540810'];
const LOTES = ['260513', 'K5041', '6B068', '251077K-251100K', 'GENERICO', '2025010203', '', null];

describe('el código de barras no es un lote', () => {
    it('los gemelos dicen lo mismo', () => {
        for (const x of [...CODIGOS, ...LOTES, '7410061200099', '036000291452', '10012345678902'])
            expect(loteEsCodigoDeBarras(x)).toBe(esCodigoDeBarras(x));
    });
    it('reconoce los cinco códigos y deja pasar los lotes', () => {
        for (const c of CODIGOS) expect(esCodigoDeBarras(c)).toBe(true);
        for (const l of LOTES) expect(esCodigoDeBarras(l)).toBe(false);
        // dígito de control malo: no es un GTIN
        expect(esCodigoDeBarras('7410061200099')).toBe(false);
    });
    it('el lector de la factura no lo toma como lote', () => {
        expect(loteValido('7410061200098')).toBeNull();
        expect(loteValido('260513')).toBe('260513');
    });
    it('la carga frena en el servidor', () => {
        const DERMA = { id: 990, nombre: 'DERMA 3 CREMA 20 GR', perecedero: true, regulado: true,
            presentaciones: [{ id: '1', unidad: 1, costo: 4.744, precio: 6 }] };
        const renglon = { descripcion: 'DERMA 3', cantidad: 5, precio: 4.744, descuento: 0, exento: false };
        const mal = lineaDelSobre(0, renglon, { tipo: 'producto', producto: DERMA, factor: 1, lote: '7410061200098', vence: '2029-05' });
        expect(mal.problemas.some(p => p.texto.includes('código de barras'))).toBe(true);
        const bien = lineaDelSobre(0, renglon, { tipo: 'producto', producto: DERMA, factor: 1, lote: '260513', vence: '2029-05' });
        expect(bien.problemas).toEqual([]);
    });
    it('la pantalla lo marca', () => {
        expect(faltaDelRenglon({ producto_id: 1, seguro: true }, { lote: '7410061200098', vence: '2029-05' }, true).lote_codigo_barras).toBe(true);
        expect(faltaDelRenglon({ producto_id: 1, seguro: true }, { lote: '260513', vence: '2029-05' }, true).lote_codigo_barras).toBe(false);
    });
});

import { cuentaDeLote, lotesPedidos } from '@nucleo/utils/trasladoTexto';

describe('cuántas trae un lote, en lo que se cuenta', () => {
    it('factor 1 con presentación: la presentación', () => {
        expect(cuentaDeLote(1, { presentacion_tipo: 'CAJA', factor: 1 })).toBe('1 caja');
        expect(cuentaDeLote(2, { presentacion_tipo: 'CAJA', factor: 1 })).toBe('2 cajas');
        expect(cuentaDeLote(3, { presentacion: 'BLISTER', factor: 1 })).toBe('3 blisteres');
    });
    it('factor mayor o sin presentación: unidades', () => {
        expect(cuentaDeLote(30, { presentacion_tipo: 'CAJA', factor: 10 })).toBe('30 unidades');
        expect(cuentaDeLote(1, {})).toBe('1 unidad');
        expect(cuentaDeLote(2, { presentacion_tipo: 'UNIDAD', factor: 1 })).toBe('2 unidades');
    });
    it('el lote aplanado lleva la presentación de su producto (PROPAL, 2026-12-02)', () => {
        const meta = { items: [{ presentacion_tipo: 'CAJA', factor: 1, lotes: [{ lote: 'K5041', vence: '2028-11-01', unidades: 1 }] }] };
        const [l] = lotesPedidos(meta);
        expect(cuentaDeLote(l.unidades, l)).toBe('1 caja');
    });
});
