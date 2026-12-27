// Una factura, un solo abono: retirar una reserva abona también las de su
// mismo pedido, y la pantalla no vuelve a pedir las que ya fueron (2026-12-26).
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DialogoRetirar from '../../src/components/caja/DialogoRetirar';

const aplicar = vi.fn();
vi.mock('@nucleo/data/creditos', () => ({ aplicarAnticipoACredito: (...a) => aplicar(...a) }));
vi.mock('@nucleo/data/bolsas', () => ({ anotarSalida: vi.fn() }));
vi.mock('@nucleo/data/reservas', () => ({
    entregarApartado: vi.fn(), fetchJuntosAlRetirar: async () => [],
    fetchParaRetirar: async () => ({ codigo: 'R-000001', producto: 'A', cliente: 'ANA', total: 2.1, pagado: 2.1, saldo: 0, efectivo: 0, otras_formas: 0, en_linea: 2.1, listo: true }),
}));

describe('retirar un pedido con varias reservas', () => {
    it('muestra el total de la factura y dice cuáles quedaron cerradas', async () => {
        aplicar.mockResolvedValueOnce({ ok: true, candidatos: [{ credito_erp: '9', factura_erp: '1', numero_doc: '1', fecha: '2026-12-26', saldo: 7.3, abona: 7.3, productos: '1 A · 1 B · 1 C' }] })
            .mockResolvedValueOnce({ ok: true, abonado: 7.3, saldo_despues: 0, reservas: [1, 2, 3] });
        const onListo = vi.fn();
        render(<DialogoRetirar sala={29} referencia={{ reserva_id: 1 }} onClose={() => {}} onListo={onListo} />);
        fireEvent.click(await screen.findByRole('button', { name: /buscar/i }));
        expect(await screen.findByText('1 A · 1 B · 1 C')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: /Abonar \$7\.30/ }));
        await waitFor(() => expect(onListo).toHaveBeenCalledWith([1, 2, 3]));
    });
});
