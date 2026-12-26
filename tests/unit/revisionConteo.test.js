import { describe, expect, it } from 'vitest';
import { esVencido, loQueFalta, motivosPara, partesDelRecuento, porAtenderEnOrden } from '@nucleo/utils/revisionConteo.js';
import { csvDeReporteDeConteo, reporteEnOrden } from '@nucleo/utils/conteoPapel.js';

const fila = (x) => ({ item_id: x.producto, producto: 'A', lote: 'L1', diferencia: -1, por_recontar: null, falta_motivo: true, recuento_a_medias: false, ...x });

describe('revisar un conteo', () => {
    it('lo recontado a medias va primero, después lo que se movió y al final los motivos', () => {
        const r = porAtenderEnOrden([fila({ producto: 'A' }), fila({ producto: 'B', por_recontar: 'SE_MOVIO_AL_CONTAR' }), fila({ producto: 'C', recuento_a_medias: true })]);
        expect(r.map((f) => f.tarea)).toEqual(['A_MEDIAS', 'RECONTAR', 'MOTIVO']);
    });
    it('un motivo de faltante no se ofrece para un sobrante, ni con los dos juntos', () => {
        const m = [{ clave: 'ROBO', para: 'FALTA' }, { clave: 'MAL', para: 'AMBOS' }];
        expect(motivosPara(m, [fila({})]).length).toBe(2);
        expect(motivosPara(m, [fila({ diferencia: 2 })]).map((x) => x.clave)).toEqual(['MAL']);
        expect(motivosPara(m, [fila({}), fila({ diferencia: 2 })]).map((x) => x.clave)).toEqual(['MAL']);
    });
    it('el recuento acepta 0, exige número y no manda un precio sin saber su contenido', () => {
        expect(partesDelRecuento([{ cantidad: '', precio: '' }], 1)).toEqual({ falta: expect.any(String), i: 0 });
        expect(partesDelRecuento([{ cantidad: '0', precio: '' }], 1)).toEqual({ partes: [{ cantidad: 0 }] });
        expect(partesDelRecuento([{ cantidad: '2', precio: '4,5' }, { cantidad: '', precio: '' }], 10)).toEqual({ partes: [{ cantidad: 2, precio: 4.5, precio_unidades: 10 }] });
        expect(partesDelRecuento([{ cantidad: '2', precio: '4' }], null)).toEqual({ partes: [{ cantidad: 2 }] });
        expect(partesDelRecuento([{ cantidad: '2', precio: '' }, { cantidad: '', precio: '5' }], 1).i).toBe(1);
    });
    it('dice lo que falta, y si la lectura se detuvo manda a Soporte', () => {
        const d = { zonas_sin_terminar: ['Vitrina'], lectura: { detenido: true }, pendiente: [{ clave: 'FALTAN_LECTURAS', cuantos: 3 }, { clave: 'FALTA_MOTIVO', cuantos: 1 }] };
        expect(loQueFalta(d).map((x) => x.texto)).toEqual(['1 zona sin terminar: Vitrina', expect.stringContaining('Soporte'), '1 diferencia sin motivo.']);
        expect(loQueFalta({ lectura: { esperan_traslado: 3 }, pendiente: [{ clave: 'FALTAN_LECTURAS', cuantos: 3 }] })[0].texto).toMatch(/traslado/);
        expect(loQueFalta({ pendiente: [] })).toEqual([]);
    });
    it('el reporte separa las diferencias y la planilla lleva una celda por encabezado', () => {
        const r = { conteo: { id: 'abcdef1234', sucursal: 'Salud 1' }, productos: [{ producto: 'A', diferencia: 0, contado: 2, existencia: 2 }, { producto: 'B', diferencia: -1, contado: 0, existencia: 1 }, { producto: 'C', diferencia: 0, contado: 0, existencia: 0 }] };
        expect(reporteEnOrden(r).conDiferencia.map((p) => p.producto)).toEqual(['B']);
        expect(reporteEnOrden(r).iguales.map((p) => p.producto)).toEqual(['A']);
        const { headers, rows } = csvDeReporteDeConteo(r);
        expect(rows).toHaveLength(3);
        rows.forEach((f) => expect(f).toHaveLength(headers.length));
    });
    it('un vencido se marca aunque estuviera entre lo que se vende', () => {
        const hoy = '2026-12-23';
        expect(esVencido({ vence: '2026-01-01' }, hoy)).toBe(true);
        expect(esVencido({ vencidos: true, vence: null }, hoy)).toBe(true);
        expect(esVencido({ vence: '2027-08-01' }, hoy)).toBe(false);
        expect(esVencido({ vence: null }, hoy)).toBe(false);
    });
});
