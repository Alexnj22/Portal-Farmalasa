import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// El histórico de sólo consulta: buscar en cada pestaña filtra sin romper la
// vista, y la descarga no se puede pedir dos veces mientras baja.

const productos = [
    { id: '1', nombre: 'MUESTRA JARABE', codigo: '7490000000011', laboratorio: 'Lab Uno', ventas: 1, unidades: 2, total: 5 },
    { id: '2', nombre: 'MUESTRA CREMA', codigo: null, laboratorio: null, ventas: 3, unidades: 4, total: 9 },
];
const datos = vi.hoisted(() => ({ ventas: vi.fn() }));
vi.mock('@nucleo/data/historico', () => ({
    leerResumenHistorico: vi.fn(async () => ({ data: { ventas: 2, total: 14, vendedores: 2 }, error: null })),
    leerVentasHistoricas: datos.ventas,
    leerVentaHistorica: vi.fn(async () => ({ data: [], error: null })),
    leerVendedoresHistoricos: vi.fn(async () => ({ data: [{ id: 1, nombre: 'ANA MUESTRA', ventas: 1, total: 9, dias: [] }, { id: 2, nombre: 'LUIS MUESTRA', ventas: 1, total: 5, dias: [] }], error: null })),
    leerProductosHistoricos: vi.fn(async () => ({ data: productos, error: null })),
}));
const exportCsv = vi.hoisted(() => vi.fn());
vi.mock('@nucleo/utils/csvExport', () => ({ exportCsv }));
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => false }) }));

const { default: VentasHistoricas } = await import('../../src/views/ventas/VentasHistoricas');
const vista = (pestana, texto = '') => (
    <VentasHistoricas pestana={pestana} historico={{ id: 99, nombre: 'Muestra' }} searchTerm={texto} filterBranch="99" setFilterBranch={() => {}}
        branchOptions={[{ value: '99', label: 'Muestra' }]} monthRange="2026-12-01|2026-12-27" setMonthRange={() => {}} privacyMode={false} setPrivacyMode={() => {}} />
);

beforeEach(() => {
    exportCsv.mockClear();
    datos.ventas.mockReset();
    datos.ventas.mockResolvedValue({ data: { cuantas: 1, filas: [{ id: 7, numero: 700, fecha: '2026-12-01', hora: '10:00:00', vendedor: 'ANA MUESTRA', total: 9 }] }, error: null });
});
afterEach(cleanup);

describe('VentasHistoricas', () => {
    it('Ventas manda lo escrito a la base', async () => {
        const { rerender } = render(vista('ventas'));
        await screen.findByText('#700');
        rerender(vista('ventas', 'ana'));
        await waitFor(() => expect(datos.ventas).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: 99, texto: 'ana', salto: 0 })));
        expect(screen.getByText('#700')).toBeTruthy();
    });

    it('Vendedores filtra lo escrito', async () => {
        const { rerender } = render(vista('vendedores'));
        await screen.findByText('LUIS MUESTRA');
        rerender(vista('vendedores', 'ana'));
        await waitFor(() => expect(screen.queryByText('LUIS MUESTRA')).toBeNull());
        expect(screen.getByText('ANA MUESTRA')).toBeTruthy();
    });

    it('Productos filtra lo escrito y no cambia el orden de lo leído', async () => {
        const { rerender } = render(vista('productos'));
        await screen.findByText('MUESTRA CREMA');
        rerender(vista('productos', 'jarabe'));
        await waitFor(() => expect(screen.queryByText('MUESTRA CREMA')).toBeNull());
        expect(screen.getByText('MUESTRA JARABE')).toBeTruthy();
        expect(productos.map((p) => p.id)).toEqual(['1', '2']);
    });

    it('la descarga se apaga mientras baja', async () => {
        render(vista('ventas'));
        await screen.findByText('#700');
        let soltar;
        datos.ventas.mockImplementation(() => new Promise((r) => { soltar = r; }));
        // Sin medidas, la barra agrupa las acciones en «Otros».
        const abrir = async () => {
            if (!screen.queryByRole('button', { name: /Descargar/ })) fireEvent.click(screen.getByRole('button', { name: /Otros/ }));
            return screen.findByRole('button', { name: /Descargar/ });
        };
        const boton = await abrir();
        expect(boton.disabled).toBe(false);
        const antes = datos.ventas.mock.calls.length;
        fireEvent.click(boton);
        await waitFor(() => expect(datos.ventas.mock.calls.length).toBe(antes + 1));
        const otraVez = await abrir();
        expect(otraVez.disabled).toBe(true);
        fireEvent.click(otraVez);
        expect(datos.ventas.mock.calls.length).toBe(antes + 1);
        soltar({ data: { filas: [{ id: 7, numero: 700, fecha: '2026-12-01', total: 9 }] }, error: null });
        await waitFor(() => expect(exportCsv).toHaveBeenCalledTimes(1));
        expect(exportCsv.mock.calls[0][3]).toBe('ventas');
        await waitFor(async () => expect((await abrir()).disabled).toBe(false));
    });
});
