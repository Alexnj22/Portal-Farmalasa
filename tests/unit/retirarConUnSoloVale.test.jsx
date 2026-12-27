// Dos encargos pagados en efectivo dentro de una factura dejaban dos vales
// (Salud 4, 18-dic). Ahora la persona marca lo que va junto y sale uno.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DialogoRetirar from '../../src/components/caja/DialogoRetirar';

const salida = vi.fn();
let juntos;
let aplicado = null;
vi.mock('@nucleo/data/creditos', () => ({ aplicarAnticipoACredito: vi.fn() }));
vi.mock('@nucleo/data/bolsas', () => ({ anotarSalida: (...a) => salida(...a) }));
const parte = (id, mas) => ({ tipo: 'encargo', id, codigo: `E-00000${id}`, producto: `P${id}`, cliente: 'ANA', customer_id: 7, total: 100, pagado: 100, saldo: 0,
    efectivo: 100, otras_formas: 0, en_linea: 0, a_devolver: 0, listo: true, aplicado: null, ...mas });
vi.mock('@nucleo/data/reservas', () => ({
    entregarApartado: vi.fn(),
    fetchParaRetirar: async () => parte(1, { total: 106.5, pagado: 106.5, efectivo: 106.5, aplicado }),
    fetchJuntosAlRetirar: async () => juntos(),
}));
const REF = { encargo_id: 1 };
const abrir = (mas) => render(<DialogoRetirar sala={28} referencia={REF} onClose={() => {}} {...mas} />);
const vale = async () => { const b = await screen.findByRole('button', { name: 'Hacer el vale' }); await waitFor(() => expect(b.disabled).toBe(false)); return b; };

beforeEach(() => { aplicado = null; salida.mockReset(); salida.mockResolvedValue({ ok: true }); juntos = () => []; });

describe('un solo vale por los anticipos de una factura', () => {
    it('con uno solo, nada cambia: sin casillas y la referencia de siempre', async () => {
        abrir();
        fireEvent.click(await vale());
        await waitFor(() => expect(salida).toHaveBeenCalled());
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(salida.mock.calls[0][0]).toMatchObject({ monto: 106.5, concepto: 'Aplica anticipo E-000001', aplicar: { encargo_id: 1 } });
        expect(salida.mock.calls[0][0].aplicar.otros).toBeUndefined();
    });

    it('lo que se marca entra en el mismo vale, por la suma', async () => {
        juntos = () => [parte(2, { total: 142.4, efectivo: 142.4 }), { ...parte(3), tipo: 'reserva', codigo: 'R-000003' }];
        const onListo = vi.fn();
        abrir({ onListo });
        fireEvent.click(await screen.findByRole('checkbox', { name: /E-000002/ }));
        expect(screen.getByText(/Un solo vale por/).textContent).toContain('$248.90');
        fireEvent.click(screen.getByRole('checkbox', { name: /R-000003/ }));
        fireEvent.click(await vale());
        await waitFor(() => expect(onListo).toHaveBeenCalledWith([3]));
        expect(salida).toHaveBeenCalledTimes(1);
        expect(salida.mock.calls[0][0]).toMatchObject({ monto: 348.9, aplicar: { encargo_id: 1, otros: [{ encargo_id: 2 }, { reserva_id: 3 }] } });
    });

    it('sin marcar, lo demás queda como hoy', async () => {
        juntos = () => [parte(2)];
        abrir();
        await screen.findByRole('checkbox');
        fireEvent.click(await vale());
        await waitFor(() => expect(salida.mock.calls[0][0]).toMatchObject({ monto: 106.5, aplicar: { encargo_id: 1 } }));
    });

    it('si no se pudo leer lo dice y deja volver a intentar', async () => {
        juntos = () => null;
        abrir();
        expect(await screen.findByText(/No se pudo ver si ANA tiene algo más listo/)).toBeTruthy();
        juntos = () => [parte(2)];
        fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
        expect(await screen.findByRole('checkbox')).toBeTruthy();
    });

    it('si la caja no contestó, lo marcado ya no cambia: se reintenta el mismo vale', async () => {
        juntos = () => [parte(2)];
        salida.mockResolvedValueOnce({ ok: false, error: Object.assign(new Error('La caja no contestó'), { sinConfirmar: true }) });
        abrir();
        fireEvent.click(await screen.findByRole('checkbox'));
        fireEvent.click(await vale());
        await waitFor(() => expect(screen.getByRole('checkbox').disabled).toBe(true));
        fireEvent.click(await vale());
        await waitFor(() => expect(salida).toHaveBeenCalledTimes(2));
        expect(salida.mock.calls[1][0]).toEqual(salida.mock.calls[0][0]);
    });

    it('un refresco de atrás con el vale en duda no relee ni borra lo marcado', async () => {
        const leidas = vi.fn(() => [parte(2)]);
        juntos = leidas;
        salida.mockResolvedValueOnce({ ok: false, error: Object.assign(new Error('La caja no contestó'), { sinConfirmar: true }) });
        const { rerender } = abrir();
        fireEvent.click(await screen.findByRole('checkbox'));
        fireEvent.click(await vale());
        await waitFor(() => expect(screen.getByRole('checkbox').disabled).toBe(true));
        aplicado = 'vale';
        rerender(<DialogoRetirar sala={28} referencia={{ encargo_id: 1 }} onClose={() => {}} />);
        await new Promise((r) => { setTimeout(r, 30); });
        expect(leidas).toHaveBeenCalledTimes(1);
        fireEvent.click(await vale());
        await waitFor(() => expect(salida).toHaveBeenCalledTimes(2));
        expect(salida.mock.calls[1][0]).toEqual(salida.mock.calls[0][0]);
    });

    it('si lo que falta va con tarjeta, dice que lo marcado se retira aparte', async () => {
        juntos = () => [parte(2, { pagado: 60, efectivo: 60, saldo: 40 })];
        abrir();
        fireEvent.click(await screen.findByRole('checkbox'));
        expect(screen.queryByText(/Retira aparte/)).toBeNull();
        fireEvent.click(await screen.findByText('Tarjeta o transferencia'));
        expect(screen.getByText(/sólo se retira E-000001\. Retira aparte E-000002\./)).toBeTruthy();
    });
});
