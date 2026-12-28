import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Compras del histórico de sólo consulta: lo escrito y el proveedor van a la
// base, la descarga trae todas las páginas y los montos siguen su permiso.

const datos = vi.hoisted(() => ({ compras: vi.fn(), productos: vi.fn(), montos: true }));
vi.mock('@nucleo/data/historico', () => ({
    leerComprasHistoricas: datos.compras,
    leerCompraHistorica: vi.fn(async () => ({ data: [{ numero: 1, codigo: null, descripcion: 'MUESTRA JARABE', cantidad: 2, costo: 3, total: 6 }], error: null })),
    leerProductosComprados: datos.productos,
}));
const exportCsv = vi.hoisted(() => vi.fn());
vi.mock('@nucleo/utils/csvExport', () => ({ exportCsv }));
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => datos.montos }) }));

const { default: ComprasHistoricas } = await import('../../src/views/purchases/ComprasHistoricas');
const { ultimosDias } = await import('@nucleo/utils/fecha');
const nada = () => {};
const vista = (pestana, texto = '') => (
    <ComprasHistoricas pestana={pestana} historico={{ id: 99, nombre: 'Muestra' }} searchTerm={texto} elegido="99" setElegido={nada} opciones={[{ value: '99', label: 'Muestra' }]}
        periodo="2026-12-01|2026-12-27" setPeriodo={nada} periodoInicial="2026-12-01|2026-12-27" CambioDeCosto={() => null} />
);

beforeEach(() => {
    datos.montos = true;
    exportCsv.mockClear();
    datos.compras.mockReset();
    datos.compras.mockImplementation(async ({ salto }) => ({ data: { cuantas: 501, suma: 6, proveedores: ['PROVEEDOR UNO'], filas: [{ compra: 700 + salto, fecha: '2026-12-01', proveedor: 'PROVEEDOR UNO', productos: 1, total: 6 }] }, error: null }));
    datos.productos.mockReset();
    datos.productos.mockResolvedValue({ data: { cuantas: 1, filas: [{ id: 1, nombre: 'MUESTRA CREMA', codigo: null, proveedor: 'PROVEEDOR UNO', ultima: '2026-12-01', primera: '2026-11-01', veces: 2, unidades: 4, costo_promedio: 2, ultimo_costo: 3 }] }, error: null });
});
afterEach(cleanup);

describe('ultimosDias', () => {
    it('a las 7 p. m. de El Salvador termina hoy, no mañana', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-28T01:00:00Z'));
        expect(ultimosDias(30)).toBe('2026-11-28|2026-12-27');
        vi.useRealTimers();
    });
});

describe('ComprasHistoricas', () => {
    it('manda lo escrito a la base y abre el detalle', async () => {
        const { rerender } = render(vista('facturas'));
        fireEvent.click(await screen.findByText('#700'));
        await screen.findByText('MUESTRA JARABE');
        rerender(vista('facturas', 'uno'));
        await waitFor(() => expect(datos.compras).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: 99, texto: 'uno', salto: 0 })));
    });

    it('la descarga trae todas las páginas', async () => {
        render(vista('facturas'));
        await screen.findByText('#700');
        // Sin medidas, la barra agrupa las acciones en «Otros».
        if (!screen.queryByRole('button', { name: /Descargar/ })) fireEvent.click(screen.getByRole('button', { name: /Otros/ }));
        fireEvent.click(await screen.findByRole('button', { name: /Descargar/ }));
        await waitFor(() => expect(exportCsv).toHaveBeenCalledTimes(1));
        expect(exportCsv.mock.calls[0][1].map((f) => f[1])).toEqual([700, 1200]);
        expect(exportCsv.mock.calls[0][3]).toBe('compras');
    });

    it('sin el permiso de montos no se ve ninguno', async () => {
        datos.montos = false;
        render(vista('facturas'));
        await screen.findByText('#700');
        expect(document.body.textContent).not.toMatch(/\$/);
    });

    it('Productos busca en la base', async () => {
        const { rerender } = render(vista('productos'));
        await screen.findByText('MUESTRA CREMA');
        rerender(vista('productos', 'crema'));
        await waitFor(() => expect(datos.productos).toHaveBeenLastCalledWith(expect.objectContaining({ texto: 'crema' })));
    });
});
