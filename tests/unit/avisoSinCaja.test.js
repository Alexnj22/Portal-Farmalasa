// El aviso de «no llegó a la caja»: corto (la pantalla cambia uno de más de
// 240 por el genérico) y diciendo dónde se resuelve cada tipo.
import { describe, it, expect } from 'vitest';
import { avisoSinCaja, TOPE_AVISO } from '../../supabase/functions/_shared/avisoSinCaja.ts';

const largo = 'X'.repeat(60);
const ingreso = (c = 'Pago de recibo') => ({ id: 1, tipo: 'ENTRADA', monto: 3, concepto: c });
const salida = (c = 'Agua') => ({ id: 2, tipo: 'SALIDA', monto: 4, concepto: c });
const bono = { id: 3, tipo: 'SALIDA', monto: 5, concepto: 'Bono de promoción', clave_envio: 'bono-9' };

describe('avisoSinCaja', () => {
    it('un ingreso nombra su botón', () => {
        const t = avisoSinCaja([ingreso()], 'corte');
        expect(t).toMatch(/^Un ingreso en efectivo no llegó a la caja \(\$3\.00 Pago de recibo\)/);
        expect(t).toMatch(/«Mandarlo a la caja» antes de hacer el corte\.$/);
    });
    it('una salida no se llama ingreso', () => {
        const t = avisoSinCaja([salida()], 'dia');
        expect(t).toMatch(/^Una salida no llegó/);
        expect(t).toMatch(/«Mandarla a la caja» antes de cerrar el día\.$/);
    });
    it('un bono manda a Bonos de promoción', () => {
        expect(avisoSinCaja([bono], 'dia')).toMatch(/el bono se resuelve en Bonos de promoción antes de cerrar el día\.$/i);
    });
    it('ingresos, salidas y bonos juntos caben en el tope', () => {
        const t = avisoSinCaja([ingreso(largo), salida(largo), bono, salida(largo)], 'corte');
        expect(t.length).toBeLessThanOrEqual(TOPE_AVISO);
        expect(t).toMatch(/^4 movimientos no llegaron a la caja/);
        expect(t).toMatch(/«Mandar a la caja» en cada uno y el bono se resuelve en Bonos de promoción/);
    });
    it('nunca pasa el tope', () => {
        for (const c of [[ingreso(largo)], [salida(largo), salida(largo)], [ingreso(largo), bono, bono]]) {
            expect(avisoSinCaja(c, 'dia').length).toBeLessThanOrEqual(TOPE_AVISO);
        }
    });
    it('un cobro de crédito dice que está sin confirmar y quién lo resuelve', () => {
        const t = avisoSinCaja([{ id: 'pagar:x', clase: 'cobro_credito', donde: 'resolver', tipo: 'ENTRADA', monto: null, concepto: 'Cobro de crédito' }], 'corte');
        expect(t).toBe('Un cobro de crédito está sin confirmar en la caja (Cobro de crédito). Administración lo resuelve en Efectivo antes de hacer el corte.');
    });
    it('con de todo un poco sigue cabiendo', () => {
        const todo = ['solicitudes', 'cuentas_por_cobrar', 'cobro', 'ventas', 'automatico', 'resolver']
            .map((donde, i) => ({ id: i, clase: 'solventacion', donde, tipo: 'SALIDA', monto: 1234.5, concepto: largo }));
        const t = avisoSinCaja([ingreso(largo), bono, ...todo], 'dia');
        expect(t.length).toBeLessThanOrEqual(TOPE_AVISO);
        expect(t).toMatch(/revisa el resto antes de cerrar el día\.$/);
    });
});
