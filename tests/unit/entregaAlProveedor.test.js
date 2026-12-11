import { describe, expect, it } from 'vitest';
import { OPERACIONES_AJUSTE, operacionesDeAjuste, solicitudDeAjuste, causaObligatoria } from '@nucleo/utils/ajusteInventario';

// «Entregar al proveedor» (2026-12-11): sólo Bodega, sale como DESCARTE y
// lleva el proveedor para que la nota de crédito lo reconozca después.
describe('entregar al proveedor', () => {
    const op = OPERACIONES_AJUSTE.find((o) => o.key === 'ENTREGA PROVEEDOR');
    it('sólo en Bodega', () => {
        expect(operacionesDeAjuste(6).some((o) => o.key === op.key)).toBe(true);
        expect(operacionesDeAjuste(1).some((o) => o.key === op.key)).toBe(false);
    });
    it('la causa la escribe la entrega', () => {
        expect(causaObligatoria('ENTREGA PROVEEDOR')).toBe(false);
        expect(causaObligatoria('DESCARTE')).toBe(true);
    });
    it('la solicitud sale como descarte y con su proveedor', () => {
        const s = solicitudDeAjuste({
            op, causa: '', lineas: [{ erp_product_id: 1, descripcion: 'X', tipo: 'UNIDAD', factor: 1, cantidad: 2 }],
            usuarioId: 'u', sala: { branchId: 9, nombre: 'Bodega', erpSucursalId: 6, erpUbicacionId: 60 },
            desdeVencidos: true, proveedor: { nit: '0614', nombre: 'Cofarsal' },
        });
        expect(s.type).toBe('INVENTORY_DISCARD_REQUEST');
        expect(s.metadata.subtipo).toBe('DESCARTE');
        expect(s.metadata.entrega_proveedor).toEqual({ nit: '0614', nombre: 'Cofarsal' });
        expect(s.metadata.reason).toBe('Entrega al proveedor Cofarsal');
        expect(s.metadata.origen_vencidos).toBe(true);
    });
});
