import { describe, it, expect } from 'vitest';
import { planDelAjuste } from '../../supabase/functions/_shared/erp-ajuste-conteo.ts';

// Qué hace el conteo que corrige la caja con cada diferencia (por lote, en
// unidades base).
describe('planDelAjuste', () => {
    it('lo sin lote contado en su lote: descargo de GENERICO y carga del lote', () => {
        const p = planDelAjuste([
            { lote: 'L1', vence: '2028-10-01', unidades: 3 },
            { lote: 'GENERICO', vence: null, unidades: -3 },
        ], true);
        expect(p.cargas).toEqual([{ is: [0], lote: 'L1', vence: '2028-10-01', unidades: 3 }]);
        expect(p.descargos).toEqual([{ is: [1], lote: 'GENERICO', unidades: 3 }]);
        expect(p.rechazos).toEqual([]);
    });
    it('no carga unidades sin lote de más en un producto con lote', () => {
        const p = planDelAjuste([{ lote: 'GENERICO', vence: null, unidades: 2 }], true);
        expect(p.cargas).toEqual([]);
        expect(p.rechazos[0].error).toMatch(/sin lote de más/);
    });
    it('un lote nuevo sin vencimiento no se carga', () => {
        expect(planDelAjuste([{ lote: 'L9', vence: null, unidades: 1 }], true).rechazos).toHaveLength(1);
    });
    it('lo ya hecho no se repite y la presentación sin factor se rechaza', () => {
        const p = planDelAjuste([
            { lote: 'L1', vence: '2028-01-01', unidades: 4, hecho: true },
            { lote: 'L2', vence: '2028-01-01', unidades: -1, factor_desconocido: true },
        ], true);
        expect(p.cargas).toEqual([]);
        expect(p.descargos).toEqual([]);
        expect(p.rechazos).toHaveLength(1);
    });
    it('sin control de lote, todo va sin lote', () => {
        const p = planDelAjuste([{ lote: 'GENERICO', vence: null, unidades: 5 }], false);
        expect(p.cargas).toEqual([{ is: [0], lote: '', vence: '', unidades: 5 }]);
    });
    it('normaliza el número del lote', () => {
        expect(planDelAjuste([{ lote: ' l1  a ', vence: '2028-01-01', unidades: 1 }], true).cargas[0].lote).toBe('L1 A');
    });

    // 2026-11-06: sin lote, las líneas sólo se distinguen por la fecha y se
    // aplican como UN movimiento.
    it('sin lote, dos sobrantes son una sola carga con la fecha de la que más sobra', () => {
        const p = planDelAjuste([
            { lote: 'GENERICO', vence: '2027-01-01', unidades: 2 },
            { lote: 'GENERICO', vence: '2028-06-01', unidades: 5 },
        ], false);
        expect(p.cargas).toEqual([{ is: [0, 1], lote: '', vence: '2028-06-01', unidades: 7 }]);
        expect(p.descargos).toEqual([]);
    });
    it('sin lote, lo que se compensa no mueve nada', () => {
        const p = planDelAjuste([
            { lote: 'GENERICO', vence: '2027-01-01', unidades: 3 },
            { lote: 'GENERICO', vence: '2028-01-01', unidades: -3 },
        ], false);
        expect(p.cargas).toEqual([]);
        expect(p.descargos).toEqual([]);
        expect(p.saldadas).toEqual([0, 1]);
    });
    it('sin lote, el neto negativo es un solo descargo', () => {
        const p = planDelAjuste([
            { lote: 'GENERICO', vence: '2027-01-01', unidades: 1 },
            { lote: 'GENERICO', vence: null, unidades: -4 },
        ], false);
        expect(p.descargos).toEqual([{ is: [0, 1], lote: '', unidades: 3 }]);
    });
    it('un perecedero sin lote no se carga sin fecha', () => {
        const p = planDelAjuste([{ lote: 'GENERICO', vence: null, unidades: 2 }], false, true);
        expect(p.cargas).toEqual([]);
        expect(p.rechazos[0].error).toMatch(/sin vencimiento/);
    });
    it('sin lote, una presentación sin factor rechaza la suma entera', () => {
        const p = planDelAjuste([
            { lote: 'GENERICO', vence: null, unidades: 2 },
            { lote: 'GENERICO', vence: null, unidades: -1, factor_desconocido: true },
        ], false);
        expect(p.cargas).toEqual([]);
        expect(p.rechazos).toHaveLength(2);
    });
});

// Perecedero sin lote con fechas cambiadas (2026-11-28): sacar todo y cargar
// por fecha, sobre lo que hay AHORA más la diferencia de cada fecha.
import { fechasDelReemplazo, vaPorReemplazoDeFechas } from '../../supabase/functions/_shared/erp-ajuste-conteo.ts';

describe('reemplazo de fechas (perecedero sin lote)', () => {
    const cambio = [
        { lote: 'GENERICO', vence: '2026-05-01', unidades: -10 },
        { lote: 'GENERICO', vence: '2027-11-01', unidades: 10 },
    ];
    it('sólo va por reemplazo si es perecedero, sin lote y hay fechas que suben y bajan', () => {
        expect(vaPorReemplazoDeFechas(cambio, false, true)).toBe(true);
        expect(vaPorReemplazoDeFechas(cambio, true, true)).toBe(false);
        expect(vaPorReemplazoDeFechas(cambio, false, false)).toBe(false);
        expect(vaPorReemplazoDeFechas([{ vence: '2027-11-01', unidades: 3 }], false, true)).toBe(false);
        expect(vaPorReemplazoDeFechas([...cambio, { vence: null, unidades: 1, factor_desconocido: true }], false, true)).toBe(false);
    });
    it('mueve la fecha: saca todo y carga en la correcta', () => {
        const r = fechasDelReemplazo({ '2026-05-01': 10 }, cambio);
        expect(r).toEqual({ ok: true, sacar: 10, destino: { '2027-11-01': 10 } });
    });
    it('lo vendido desde el conteo no se deshace: sale de la fecha más próxima', () => {
        // Contó 10 @2027-11 (el sistema decía 10 @2026-05); se vendieron 2 → la caja tiene 8 @2026-05.
        const r = fechasDelReemplazo({ '2026-05-01': 8 }, cambio);
        expect(r).toEqual({ ok: true, sacar: 8, destino: { '2027-11-01': 8 } });
    });
    it('respeta las fechas que el conteo no tocó', () => {
        const r = fechasDelReemplazo({ '2026-05-01': 10, '2028-01-01': 4 }, cambio);
        expect(r).toEqual({ ok: true, sacar: 14, destino: { '2027-11-01': 10, '2028-01-01': 4 } });
    });
    it('lo vendido de una fecha que no estaba sale de la más próxima', () => {
        // Contó 3 @2027-01 y 5 @2028-01; la caja tiene 6 @2026-05 (se vendieron 2 desde el conteo).
        const r = fechasDelReemplazo({ '2026-05-01': 6 }, [
            { vence: '2026-05-01', unidades: -8 },
            { vence: '2027-01-01', unidades: 3 },
            { vence: '2028-01-01', unidades: 5 },
        ]);
        expect(r).toEqual({ ok: true, sacar: 6, destino: { '2027-01-01': 1, '2028-01-01': 5 } });
    });
    it('no reemplaza si quedarían unidades sin vencimiento', () => {
        const r = fechasDelReemplazo({ '': 3, '2026-05-01': 10 }, cambio);
        expect(r.ok).toBe(false);
        expect(r.error).toMatch(/sin vencimiento/);
    });
    it('no reemplaza si salió más de lo contado', () => {
        const r = fechasDelReemplazo({ '2026-05-01': 2 }, [
            { vence: '2026-05-01', unidades: -10 },
            { vence: '2027-11-01', unidades: 1 },
        ]);
        expect(r.ok).toBe(false);
    });
    it('las líneas ya hechas no cuentan', () => {
        const r = fechasDelReemplazo({ '2026-05-01': 10 }, cambio.map((l) => ({ ...l, hecho: true })));
        expect(r).toEqual({ ok: true, sacar: 10, destino: { '2026-05-01': 10 } });
    });
});

describe('reemplazo de fechas: el mes del conteo contra el día de la caja', () => {
    it('cruza por mes y conserva la fecha de la caja', () => {
        const r = fechasDelReemplazo({ '2026-05-31': 10, '2027-11-30': 2 }, [
            { vence: '2026-05-01', unidades: -10 },
            { vence: '2027-11-01', unidades: 10 },
        ]);
        expect(r).toEqual({ ok: true, sacar: 12, destino: { '2027-11-30': 12 } });
    });
});
