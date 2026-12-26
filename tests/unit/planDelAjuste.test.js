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
        expect(r).toEqual({ ok: true, sacar: 8, destino: { '2027-11-01': 8 }, absorbido: 2 });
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
        expect(r).toEqual({ ok: true, sacar: 6, destino: { '2027-01-01': 1, '2028-01-01': 5 }, absorbido: 2 });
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

// Con lote: lo que salió después del conteo (2026-11-30). «Supón que sale lo
// que vence primero».
import { descontarLoQueYaSalio, stockPorLote } from '../../supabase/functions/_shared/erp-ajuste-conteo.ts';
describe('descontarLoQueYaSalio', () => {
    const conteo = planDelAjuste([
        { lote: 'A', vence: '2027-03-01', unidades: 4 },
        { lote: 'B', vence: '2027-06-01', unidades: 2 },
        { lote: 'C', vence: '2027-09-01', unidades: 2 },
        { lote: 'GENERICO', vence: null, unidades: -8 },
    ], true);
    it('el ejemplo: se contaron 4+2+2 sin lote, salieron 5, quedan 3', () => {
        const r = descontarLoQueYaSalio(conteo, stockPorLote([{ numero: 'GENERICO', stock: 3 }]));
        expect(r.ok).toBe(true);
        expect(r.yaSalio).toBe(5);
        expect(r.plan.descargos).toEqual([{ is: [3], lote: 'GENERICO', unidades: 3 }]);
        expect(r.plan.cargas).toEqual([
            { is: [1], lote: 'B', vence: '2027-06-01', unidades: 1 },
            { is: [2], lote: 'C', vence: '2027-09-01', unidades: 2 },
        ]);
        expect(r.saldadas).toEqual([0]);
        // Lo que queda en el sistema = lo que hay en el estante.
        const queda = 3 - 3 + r.plan.cargas.reduce((n, c) => n + c.unidades, 0);
        expect(queda).toBe(3);
    });
    it('si nada salió, el plan no cambia', () => {
        const r = descontarLoQueYaSalio(conteo, { GENERICO: 8 });
        expect(r).toEqual({ ok: true, plan: conteo, yaSalio: 0, saldadas: [] });
    });
    it('si entró más, igual se saca sólo lo del conteo', () => {
        const r = descontarLoQueYaSalio(conteo, { GENERICO: 20 });
        expect(r.ok && r.plan.descargos[0].unidades).toBe(8);
    });
    it('si salió todo, no se carga nada y no se descarga nada', () => {
        const r = descontarLoQueYaSalio(conteo, {});
        expect(r.ok).toBe(true);
        expect(r.ok && r.plan.cargas).toEqual([]);
        expect(r.ok && r.plan.descargos).toEqual([]);
    });
    it('si salió más de lo que se puede cubrir, no se toca y se recuenta', () => {
        const solo = planDelAjuste([{ lote: 'X', vence: '2028-01-01', unidades: -4 }], true);
        const r = descontarLoQueYaSalio(solo, { X: 3 });
        expect(r.ok).toBe(false);
        expect(!r.ok && r.error).toMatch(/vuelve a contarlo/);
    });
    it('el lote con L renombrado y traslados después (AMOXICILINA)', () => {
        const p = planDelAjuste([
            { lote: '6A5013', vence: '2028-01-01', unidades: 8130 },
            { lote: 'L6A5013', vence: '2028-01-01', unidades: -8130 },
        ], true);
        const r = descontarLoQueYaSalio(p, stockPorLote([{ numero: 'l6a5013', stock: 7830 }]));
        expect(r.ok && r.plan.descargos[0].unidades).toBe(7830);
        expect(r.ok && r.plan.cargas[0].unidades).toBe(7830);
    });
    it('dos descargos del mismo lote comparten lo que hay', () => {
        const p = planDelAjuste([
            { lote: 'N', vence: '2028-01-01', unidades: 5 },
            { lote: 'V', vence: '2027-01-01', unidades: -3 },
            { lote: 'V', vence: '2027-02-01', unidades: -2 },
        ], true);
        const r = descontarLoQueYaSalio(p, { V: 4 });
        expect(r.ok && r.plan.descargos.reduce((n, d) => n + d.unidades, 0)).toBe(4);
        expect(r.ok && r.plan.cargas[0].unidades).toBe(4);
    });
});

import { faltaParaRevertir } from '../../supabase/functions/_shared/erp-ajuste-conteo.ts';

describe('revertir un ajuste', () => {
    const plan = planDelAjuste([
        { lote: 'L1', vence: '2028-01-01', unidades: -4 },
        { lote: 'L2', vence: '2028-01-01', unidades: 2 },
    ], true);
    it('alcanza si el lote tiene lo que hay que sacar', () => {
        expect(faltaParaRevertir(plan, { porLote: { L1: 4 }, total: 4 }, true)).toBeNull();
    });
    it('no se completa con otro lote', () => {
        expect(faltaParaRevertir(plan, { porLote: { L1: 3, L2: 50 }, total: 53 }, true)).toBe('lote L1: hay 3 y hay que sacar 4');
    });
    it('sin control de lote cuenta el total', () => {
        const p = planDelAjuste([{ lote: 'GENERICO', vence: null, unidades: -5 }], false);
        expect(faltaParaRevertir(p, { porLote: {}, total: 5 }, false)).toBeNull();
        expect(faltaParaRevertir(p, { porLote: {}, total: 4 }, false)).toBe('hay 4 y hay que sacar 5');
    });
});
