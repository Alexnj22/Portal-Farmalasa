import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { functions: { invoke } } }));
vi.mock('@nucleo/data/audit', () => ({ anotar: vi.fn() }));

const { corregirLotesDeCaja } = await import('@nucleo/data/inventoryMovements');
const { puedeTraerOtroLote, problemasDeLinea } = await import('@nucleo/utils/ajusteInventario');

const linea = (extra = {}) => ({
    id: 'l1', erp_product_id: 7, descripcion: 'ANARA', tipo: 'SOBRE', factor: 4, cantidad: '2',
    lote: 'BFD028', vence: '2029-04-01', exige: { regulado: true }, unidadesEnSala: 72, ...extra,
});

describe('corregirLotesDeCaja', () => {
    beforeEach(() => invoke.mockReset());

    it('corrige en unidades y deja la línea con el lote de la caja', async () => {
        invoke.mockResolvedValue({ data: { ok: true, lote: 'BXX111', vence: '2028-06-01' }, error: null });
        const r = await corregirLotesDeCaja({
            erpSucursalId: 2, etiqueta: 'Descarte',
            lineas: [linea({ otroLote: { envio: { lote: 'BXX111', vence: '2028-06-01' } } }), linea({ id: 'l2', lote: 'OTRO' })],
        });
        expect(r.error).toBeNull();
        expect(invoke).toHaveBeenCalledTimes(1);
        const body = invoke.mock.calls[0][1].body;
        expect(body).toMatchObject({ erp_sucursal_id: 2, lote: 'BFD028', unidades: 8, lote_nuevo: 'BXX111', vence_nuevo: '2028-06-01' });
        expect(body.motivo).toBe('Descarte: la caja trae el lote BXX111');
        expect(r.lineas[0]).toMatchObject({ lote: 'BXX111', vence: '2028-06-01' });
        expect(r.lineas[0].otroLote).toBeUndefined();
        expect(r.lineas[1].lote).toBe('OTRO');
    });

    it('si falla, frena y conserva lo ya corregido', async () => {
        invoke
            .mockResolvedValueOnce({ data: { ok: true, lote: 'A1', vence: '2028-01-01' }, error: null })
            .mockResolvedValueOnce({ data: { ok: false, error: 'Ese lote ya existe con otra fecha.' }, error: null });
        const r = await corregirLotesDeCaja({
            erpSucursalId: 2, etiqueta: 'Descarte',
            lineas: [
                linea({ otroLote: { envio: { lote: 'A1', vence: '2028-01-01' } } }),
                linea({ id: 'l2', otroLote: { envio: { lote: 'B2', vence: '2028-02-01' } } }),
            ],
        });
        expect(r.error).toMatch(/ANARA: no se pudo poner el lote de la caja\. Ese lote ya existe/);
        expect(r.lineas[0]).toMatchObject({ lote: 'A1' });
        expect(r.lineas[0].otroLote).toBeUndefined();
        expect(r.lineas[1].otroLote).toBeTruthy();
    });
});

describe('puedeTraerOtroLote / problemasDeLinea', () => {
    it('sólo al descargar un regulado con lote registrado', () => {
        expect(puedeTraerOtroLote(linea(), { esCarga: false })).toBe(true);
        expect(puedeTraerOtroLote(linea(), { esCarga: true })).toBe(false);
        expect(puedeTraerOtroLote(linea({ lote: 'GENERICO' }), { esCarga: false })).toBe(false);
        expect(puedeTraerOtroLote(linea({ exige: { regulado: false } }), { esCarga: false })).toBe(false);
    });
    it('abierto y sin copiar, falta el lote de la caja', () => {
        const op = { llevaLote: true, esCarga: false, esPerecedero: false };
        expect(problemasDeLinea(linea({ otroLote: { lote: '', vence: '' } }), op)).toContain('lote de la caja');
        expect(problemasDeLinea(linea({ otroLote: { envio: { lote: 'X', vence: '2028-01-01' } } }), op)).not.toContain('lote de la caja');
    });
});
