import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

// Personal del histórico: sólo nombres y fechas; un fallo no se ve como «Sin vendedores».

const leer = vi.hoisted(() => vi.fn());
vi.mock('@nucleo/data/historico', () => ({ leerVendedoresHistoricos: leer }));
const { default: VendedoresHistoricos } = await import('../../src/views/personal/VendedoresHistoricos');
const { vendedoresDelHistorico } = await import('@nucleo/utils/historico');

const dias = (...f) => f.map((fecha) => ({ fecha, ventas: 1, total: 1 }));
const filas = [
    { id: 1, nombre: 'ANA MUESTRA', dias: dias('2026-03-02', '2026-01-05') },
    { id: 2, nombre: 'LUIS MUESTRA', dias: dias('2026-06-01') },
];
afterEach(cleanup);

describe('VendedoresHistoricos', () => {
    it('saca la primera y la última venta, y pone primero a quien vendió más recientemente', () => {
        expect(vendedoresDelHistorico(filas)).toEqual([
            { id: 2, nombre: 'LUIS MUESTRA', primera: '2026-06-01', ultima: '2026-06-01' },
            { id: 1, nombre: 'ANA MUESTRA', primera: '2026-01-05', ultima: '2026-03-02' },
        ]);
        expect(vendedoresDelHistorico(filas, 'ana').map((v) => v.id)).toEqual([1]);
        expect(vendedoresDelHistorico(null)).toEqual([]);
    });
    it('muestra los nombres y filtra lo escrito', async () => {
        leer.mockResolvedValue({ data: filas, error: null });
        const { rerender } = render(<VendedoresHistoricos historico={{ id: 99 }} busqueda="" />);
        await screen.findByText('LUIS MUESTRA');
        rerender(<VendedoresHistoricos historico={{ id: 99 }} busqueda="ana" />);
        await waitFor(() => expect(screen.queryByText('LUIS MUESTRA')).toBeNull());
        expect(screen.getByText('ANA MUESTRA')).toBeTruthy();
    });
    it('si no se pudo leer, lo dice y no aparece vacío', async () => {
        leer.mockResolvedValue({ data: null, error: { message: 'x' } });
        render(<VendedoresHistoricos historico={{ id: 99 }} busqueda="" />);
        await screen.findByText('No se pudo cargar la lista de vendedores.');
        expect(screen.queryByText('Sin vendedores')).toBeNull();
    });
});
