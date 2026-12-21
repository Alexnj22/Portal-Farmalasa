import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';

// Familias en Pedidos, modo observar: se lee al abrir (pesa como un pedido),
// con las sucursales elegidas, y muestra sólo donde la familia y el pedido de
// hoy no dicen lo mismo.

const FILAS = [
    { familia_id: 1, nombre: 'Amoxicilina 500', unidad_base: 'cápsulas', erp_sucursal_id: 1,
      existencia_base: 40, min_base: 60, max_base: 200, velocidad_base: 3, pediria_base: 160, pedido_hoy_base: 100,
      empaques: [{ product_id: 9, nombre: 'Amoxi x100', unidades_base: 100, existencia: 0, pedido_hoy: 1 }] },
    { familia_id: 2, nombre: 'Ibuprofeno 400', unidad_base: 'tabletas', erp_sucursal_id: 1,
      existencia_base: 90, min_base: 30, max_base: 120, velocidad_base: 1, pediria_base: 30, pedido_hoy_base: 30, empaques: [] },
];
const leerFamiliasEnPedido = vi.fn(async () => ({ data: { modo: 'observar', familias: FILAS }, error: null }));
vi.mock('@nucleo/data/familias', () => ({ leerFamiliasEnPedido: (...a) => leerFamiliasEnPedido(...a) }));

const FamiliasEnObservacion = (await import('../../src/views/pedidos/FamiliasEnObservacion')).default;

beforeEach(() => leerFamiliasEnPedido.mockClear());

describe('FamiliasEnObservacion', () => {
    it('no lee nada hasta que se abre', async () => {
        render(<FamiliasEnObservacion sucursales={[1]} />);
        await act(async () => {});
        expect(leerFamiliasEnPedido).not.toHaveBeenCalled();
    });

    it('al abrir lee con las sucursales elegidas y muestra sólo las diferencias', async () => {
        render(<FamiliasEnObservacion sucursales={[1, 3]} />);
        fireEvent.click(screen.getByRole('button', { expanded: false }));
        await act(async () => {});
        expect(leerFamiliasEnPedido).toHaveBeenCalledWith([1, 3]);
        expect(screen.getByText('Amoxicilina 500')).toBeTruthy();
        expect(screen.getByText(/La familia pediría 160 · hoy van 100 cápsulas/)).toBeTruthy();
        expect(screen.queryByText('Ibuprofeno 400')).toBeNull();
    });

    it('sin familias no dice que piden lo mismo', async () => {
        leerFamiliasEnPedido.mockResolvedValueOnce({ data: { modo: 'observar', familias: [] }, error: null });
        render(<FamiliasEnObservacion sucursales={[1]} />);
        fireEvent.click(screen.getByRole('button', { expanded: false }));
        await act(async () => {});
        expect(screen.getByText('Todavía no hay familias confirmadas en estas sucursales')).toBeTruthy();
    });

    it('sin sucursales elegidas pide todas', async () => {
        render(<FamiliasEnObservacion sucursales={[]} />);
        fireEvent.click(screen.getByRole('button', { expanded: false }));
        await act(async () => {});
        expect(leerFamiliasEnPedido).toHaveBeenCalledWith(null);
    });

    it('abrir, cerrar y reabrir mientras lee no lanza otra lectura', async () => {
        let soltar;
        leerFamiliasEnPedido.mockImplementationOnce(() => new Promise((ok) => { soltar = ok; }));
        render(<FamiliasEnObservacion sucursales={[1]} />);
        const boton = screen.getByRole('button', { expanded: false });
        fireEvent.click(boton); fireEvent.click(boton); fireEvent.click(boton);
        expect(leerFamiliasEnPedido).toHaveBeenCalledTimes(1);
        await act(async () => { soltar({ data: { modo: 'observar', familias: FILAS }, error: null }); });
        expect(screen.getByText('Amoxicilina 500')).toBeTruthy();
    });

    it('descarta la respuesta si cambiaron las sucursales', async () => {
        let soltar;
        leerFamiliasEnPedido.mockImplementationOnce(() => new Promise((ok) => { soltar = ok; }));
        const { rerender } = render(<FamiliasEnObservacion sucursales={[1]} />);
        fireEvent.click(screen.getByRole('button', { expanded: false }));
        rerender(<FamiliasEnObservacion sucursales={[2]} />);
        await act(async () => { soltar({ data: { modo: 'observar', familias: FILAS }, error: null }); });
        expect(screen.queryByText('Amoxicilina 500')).toBeNull();
        expect(screen.queryByText(/Todavía no hay familias/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Ver con éstas' })).toBeTruthy();
    });

    it('si la lectura lanza, avisa y deja reintentar', async () => {
        leerFamiliasEnPedido.mockRejectedValueOnce(new Error('red'));
        render(<FamiliasEnObservacion sucursales={[1]} />);
        fireEvent.click(screen.getByRole('button', { expanded: false }));
        await act(async () => {});
        expect(screen.getByText('No se pudo completar. Intenta de nuevo.')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
        await act(async () => {});
        expect(leerFamiliasEnPedido).toHaveBeenCalledTimes(2);
        expect(screen.getByText('Amoxicilina 500')).toBeTruthy();
    });
});
