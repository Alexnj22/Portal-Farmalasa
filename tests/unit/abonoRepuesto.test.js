import { describe, it, expect } from 'vitest';
import { abonoRepuesto } from '../../supabase/functions/_shared/abonoRepuesto.ts';

// Tras borrar el abono viejo, la caja tenía [10, 11]. El reemplazo es el que
// aparece FUERA de esa lista con el mismo monto; si no está, hay que abonar.
describe('abonoRepuesto', () => {
    const tras = ['10', '11'];
    it('sin abono nuevo: todavía no entró', () => {
        expect(abonoRepuesto(tras, [{ erp_id: '10', monto: 5 }, { erp_id: '11', monto: 39.5 }], 39.5)).toBeNull();
    });
    it('un abono nuevo con el mismo monto: ya entró (un intento sin respuesta)', () => {
        const r = abonoRepuesto(tras, [{ erp_id: '10', monto: 5 }, { erp_id: '12', monto: 39.5 }], 39.5);
        expect(r?.erp_id).toBe('12');
    });
    it('uno nuevo con OTRO monto no cuenta', () => {
        expect(abonoRepuesto(tras, [{ erp_id: '12', monto: 20 }], 39.5)).toBeNull();
    });
    it('uno de los que ya estaban, aunque tenga el monto, no cuenta', () => {
        expect(abonoRepuesto(tras, [{ erp_id: '11', monto: 39.5 }], 39.5)).toBeNull();
    });
    it('los centavos se comparan sin errores de coma flotante', () => {
        expect(abonoRepuesto([], [{ erp_id: '9', monto: 0.1 + 0.2 }], 0.3)?.erp_id).toBe('9');
    });
    it('una fila sin id no sirve como reemplazo', () => {
        expect(abonoRepuesto([], [{ erp_id: null, monto: 5 }], 5)).toBeNull();
    });
});
