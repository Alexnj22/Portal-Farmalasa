import { describe, expect, it, vi } from 'vitest';
import {
    avisoDeReserva, clienteTrasElDui, cuentaDeReserva, duiLegible, errorDeTelefonoNuevo, lugarDeReserva, marcaDeCuenta, porQueNoSeConfirma, resultadoDeDuiVisto, telefonoLegible,
} from '@nucleo/utils/duiVisto';
import { accionesDeReservaNucleo, agruparPorPedido } from '@nucleo/utils/reservasDeSala';
import { dejarDuiVisto, tomarCambioDeCliente, tomarDuiVisto } from '../../apps/mobile/componentes/clientes/duiVisto';
import { motivoPorRevisar } from '@nucleo/utils/clientesPorRevisar';

const CUENTA = { customer_id: 478, dui_declarado: '959000014', telefono: '79590001' };
const reserva = (extra = {}) => ({ id: 1, estado: 'lista', pedido: 'P-ABC234', cuenta_por_confirmar: CUENTA, tiene_app: true, ...extra });
const ks = (r, o) => accionesDeReservaNucleo(r, o).map((a) => a.k);

describe('«DUI visto»', () => {
    it('sólo llevan marca las cuentas sin ver o por revisar', () => {
        expect(marcaDeCuenta({ estado: 'por_confirmar' }).label).toBe('DUI por confirmar');
        expect(marcaDeCuenta({ estado: 'por_revisar' }).label).toBe('DUI por revisar');
        for (const c of [{ estado: 'confirmada' }, { estado: 'ajena' }, null, undefined]) expect(marcaDeCuenta(c)).toBeNull();
    });

    it('muestra el DUI y el teléfono como en el documento', () => {
        expect(duiLegible('959000014')).toBe('95900001-4');
        expect(telefonoLegible('50379590001')).toBe('7959-0001');
    });

    it('el teléfono nuevo sigue la regla de la base', () => {
        expect(errorDeTelefonoNuevo('', '79590001')).toBeTruthy();
        expect(errorDeTelefonoNuevo('5555-5555', '79590001')).toBeTruthy();
        expect(errorDeTelefonoNuevo('7959-000', '79590001')).toBeTruthy();
        expect(errorDeTelefonoNuevo('7959-0001', '79590001')).toMatch(/mismo/);
        expect(errorDeTelefonoNuevo('7959-0002', '79590001')).toBe('');
        expect(errorDeTelefonoNuevo('503 6123-4567', '79590001')).toBe('');
    });

    it('en una reserva va antes de retirar, sólo con permiso y con la cuenta sin confirmar', () => {
        expect(ks(reserva(), { puedeVerDui: true }).slice(0, 2)).toEqual(['dui', 'retirar']);
        expect(ks(reserva(), {})).not.toContain('dui');
        expect(ks(reserva({ cuenta_por_confirmar: null }), { puedeVerDui: true })).not.toContain('dui');
        expect(ks(reserva({ estado: 'pendiente' }), { puedeVerDui: true })[0]).not.toBe('dui');
        expect(ks(reserva({ estado: 'pendiente' }), { puedeVerDui: true })).toContain('dui');
    });

    it('un pedido de varios productos conserva la cuenta', () => {
        const [g] = agruparPorPedido([reserva(), reserva({ id: 2 })]);
        expect(cuentaDeReserva(g)).toEqual(CUENTA);
        expect(ks(g, { puedeVerDui: true })).toContain('dui');
    });

    it('sin pedido no se confirma como entrega: la base lo exige', () => {
        expect(lugarDeReserva({ pedido: 'P-ABC234' })).toEqual({ en: 'entrega', pedido: 'P-ABC234' });
        expect(lugarDeReserva({})).toEqual({ en: 'ficha', pedido: null });
    });

    it('cada respuesta dice lo suyo', () => {
        expect(resultadoDeDuiVisto({ ok: true, estado: 'confirmada' }).tipo).toBe('success');
        expect(resultadoDeDuiVisto({ ok: true, estado: 'por_revisar', por_revisar: true }).tipo).toBe('warning');
        expect(resultadoDeDuiVisto({ ok: true, estado: 'ajena', por_revisar: false }, { en: 'entrega' }).texto)
            .toBe('Ahora puede entrar con su número. La reserva se entrega con su código.');
        expect(resultadoDeDuiVisto({ ok: true, estado: 'ajena', por_revisar: true }).tipo).toBe('warning');
        expect(resultadoDeDuiVisto({ ok: true, ya: true, estado: 'confirmada' }).tipo).toBe('info');
        for (const estado of ['por_revisar', 'ajena']) expect(resultadoDeDuiVisto({ ok: true, ya: true, estado }).texto).toMatch(/no canjea/);
        expect(porQueNoSeConfirma({ estado: 'por_confirmar' })).toBe('');
        expect(motivoPorRevisar('dui_declarado').label).toBe('DUI de otro cliente');
    });
});

describe('la venta abierta cambia de cliente cuando el teléfono no era suyo', () => {
    it('sólo cambia si la base respondió otro cliente', () => {
        expect(clienteTrasElDui({ customer_id: 700 }, 478)).toBe(700);
        for (const r of [{ customer_id: 478 }, { customer_id: null }, { ok: true, ya: true }, null]) expect(clienteTrasElDui(r, '478')).toBeNull();
    });

    it('app: confirmado desde los datos del cliente, la preventa igual se entera', () => {
        dejarDuiVisto({ de: '478', customer_id: 700 });
        expect(tomarDuiVisto('478')?.customer_id).toBe(700);   // lo recoge la ficha
        expect(tomarCambioDeCliente(478)).toBe(700);           // y al volver, la preventa
        expect(tomarCambioDeCliente(478)).toBeNull();
    });

    it('app: a los pocos minutos vence, y otra venta no cambia sola', () => {
        vi.useFakeTimers();
        try {
            dejarDuiVisto({ de: 478, customer_id: 700 });
            vi.advanceTimersByTime(4 * 60 * 1000);
            expect(tomarCambioDeCliente(478)).toBe(700);
            dejarDuiVisto({ de: 478, customer_id: 700 });
            vi.advanceTimersByTime(6 * 60 * 1000);
            expect(tomarCambioDeCliente(478)).toBeNull();
        } finally { vi.useRealTimers(); }
    });

    it('app: si el teléfono era suyo, la venta no cambia', () => {
        dejarDuiVisto({ de: 478, customer_id: 478 });
        expect(tomarCambioDeCliente(478)).toBeNull();
    });

    it('sin permiso no se nombra el botón', () => {
        expect(avisoDeReserva(true)).toContain('«DUI visto»');
        expect(avisoDeReserva(false)).not.toContain('«DUI visto»');
    });
});
