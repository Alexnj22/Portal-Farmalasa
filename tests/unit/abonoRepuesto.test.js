import { describe, it, expect } from 'vitest';
import { abonoRepuesto } from '../../supabase/functions/_shared/abonoRepuesto.ts';

// Tras borrar el abono viejo, la caja tenía [10, 11]. El reemplazo es el que
// aparece FUERA de esa lista con el mismo monto y la misma forma, y que el
// portal no haya anotado como otro cobro. Si no está, hay que abonar; si hay
// más de uno, no se decide.
const E = 'Efectivo';
const a = (erp_id, monto, forma = E, documento = null) => ({ erp_id, monto, forma, documento });
const b = (monto, forma = E, documento = null) => ({ monto, forma, documento });

describe('abonoRepuesto', () => {
    const tras = ['10', '11'];
    it('sin abono nuevo: todavía no entró', () => {
        expect(abonoRepuesto(tras, [a('10', 5), a('11', 39.5)], b(39.5))).toBeNull();
    });
    it('un abono nuevo con el mismo monto y forma: ya entró (un intento sin respuesta)', () => {
        const r = abonoRepuesto(tras, [a('10', 5), a('12', 39.5)], b(39.5));
        expect(r?.abono?.erp_id).toBe('12');
    });
    it('uno nuevo con OTRO monto no cuenta', () => {
        expect(abonoRepuesto(tras, [a('12', 20)], b(39.5))).toBeNull();
    });
    it('uno nuevo con OTRA forma no cuenta', () => {
        expect(abonoRepuesto(tras, [a('12', 39.5, 'Transferencia')], b(39.5))).toBeNull();
    });
    it('con documento, tiene que coincidir (sin espacios ni mayúsculas)', () => {
        expect(abonoRepuesto([], [a('12', 39.5, 'Transferencia', 'ab 77')], b(39.5, 'Transferencia', 'AB77'))?.abono?.erp_id).toBe('12');
        expect(abonoRepuesto([], [a('12', 39.5, 'Transferencia', 'AB78')], b(39.5, 'Transferencia', 'AB77'))).toBeNull();
    });
    it('uno de los que ya estaban, aunque tenga el monto, no cuenta', () => {
        expect(abonoRepuesto(tras, [a('11', 39.5)], b(39.5))).toBeNull();
    });
    it('la cuota que el portal anotó como OTRO cobro no es la reposición', () => {
        // El cliente pagó la cuota siguiente (13) mientras la reposición esperaba.
        expect(abonoRepuesto(tras, [a('13', 39.5)], b(39.5), ['13'])).toBeNull();
    });
    it('dos candidatos: dudoso, ni repuesto ni se abona otra vez', () => {
        const r = abonoRepuesto(tras, [a('12', 39.5), a('13', 39.5)], b(39.5));
        expect(r?.dudoso?.length).toBe(2);
        expect(r?.abono).toBeUndefined();
    });
    it('los centavos se comparan sin errores de coma flotante', () => {
        expect(abonoRepuesto([], [a('9', 0.1 + 0.2)], b(0.3))?.abono?.erp_id).toBe('9');
    });
    it('una fila sin id no sirve como reemplazo', () => {
        expect(abonoRepuesto([], [a(null, 5)], b(5))).toBeNull();
    });
});
