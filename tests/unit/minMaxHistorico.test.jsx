import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Mín/Máx del histórico de sólo consulta: sólo lo que está en el catálogo, con
// búsqueda, y la descarga suma lo mismo que la pantalla.

const caso = vi.hoisted(() => ({ descargar: true, exportCsv: vi.fn() }));
const fila = (id, extra) => ({ id, product_id: id, nombre: `MUESTRA ${id}`, laboratorio: 'LAB', origen: 'ventas', unidades_mes: 3, venta_mes: 9, min: 1, max: 3, min_calc: 1, max_calc: 3, costo: 0.335, ...extra });
vi.mock('@nucleo/data/historico', () => ({
    leerMinMaxHistorico: vi.fn(async () => ({ error: null, data: [
        fila(1), fila(2, { nombre: 'JARABE DOS', min: null, max: null, max_calc: null }), fila(5, { anteriores: 'POMADA VIEJA' }),
        fila(3, { product_id: null, producto_id: 70, nombre: 'SIN CATALOGO', estado: 'por_confirmar' }), fila(6, { product_id: null, producto_id: 71, nombre: 'TAMPOCO', estado: 'sin_producto' }),
        fila(4, { origen: 'referencia', nombre: 'UNA SOLA', sucursales: 1, referencia: 2 }), fila(7, { origen: 'referencia', nombre: 'EN CINCO', sucursales: 5, referencia: 2 }),
    ] })),
    leerProductosDelHistorico: vi.fn(async () => ({ error: null, data: [{ id: 70, codigo: '7500', proveedor: 'PROVEEDOR UNO', ultima_compra: '2026-12-01' }] })),
}));
vi.mock('@nucleo/utils/csvExport', () => ({ exportCsv: caso.exportCsv }));
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => caso.descargar }) }));

const { default: MinMaxHistorico } = await import('../../src/views/productos/MinMaxHistorico');
const vista = (texto = '') => <MinMaxHistorico historico={{ id: 99 }} searchTerm={texto} elegido="99" setElegido={() => {}} opciones={[{ value: '99', label: 'Muestra' }]} />;

// Sin medidas, la barra agrupa sus filtros en «Más filtros».
const irA = async (lista) => {
    if (!screen.queryByText(lista)) fireEvent.click(screen.getByRole('button', { name: /Más filtros/ }));
    fireEvent.click(await screen.findByText(lista));
};
beforeEach(() => { caso.descargar = true; caso.exportCsv.mockClear(); });
afterEach(cleanup);

describe('MinMaxHistorico', () => {
    it('muestra sólo lo del catálogo y busca', async () => {
        const { rerender } = render(vista());
        await screen.findByText('MUESTRA 1');
        expect(screen.queryByText('SIN CATALOGO')).toBeNull();
        expect(screen.queryByText('EN CINCO')).toBeNull();
        expect(screen.getByText('Pocas ventas para calcularlo')).toBeTruthy();
        rerender(vista('jarabe'));
        await waitFor(() => expect(screen.queryByText('MUESTRA 1')).toBeNull());
        expect(screen.getByText('JARABE DOS')).toBeTruthy();
    });

    it('dice el nombre del histórico cuando la coincidencia sale de ahí', async () => {
        render(vista('pomada'));
        await screen.findByText(/En el histórico: POMADA VIEJA/);
        expect(screen.queryByText('MUESTRA 1')).toBeNull();
    });

    it('No los tenemos: con su último proveedor, y lo pendiente marcado', async () => {
        render(vista());
        await screen.findByText('MUESTRA 1');
        await irA('No los tenemos');
        await screen.findByText('SIN CATALOGO');
        expect(screen.getByText('PROVEEDOR UNO')).toBeTruthy();
        expect(screen.getAllByText('Por confirmar')).toHaveLength(1);
        expect(screen.queryByText('MUESTRA 1')).toBeNull();
    });

    it('Agregar de los nuestros: lo recomendado va primero', async () => {
        render(vista());
        await screen.findByText('MUESTRA 1');
        await irA('Agregar de los nuestros');
        await screen.findByText('EN CINCO');
        expect(screen.getAllByText('Recomendado')).toHaveLength(1);
        const t = document.body.textContent;
        expect(t.indexOf('EN CINCO')).toBeLessThan(t.indexOf('UNA SOLA'));
    });

    it('la descarga suma lo mismo que la pantalla', async () => {
        render(vista());
        await screen.findByText(/cuesta \$2\.02/);
        if (!screen.queryByRole('button', { name: /Descargar/ })) fireEvent.click(screen.getByRole('button', { name: /Otros/ }));
        fireEvent.click(await screen.findByRole('button', { name: /Descargar/ }));
        expect(caso.exportCsv.mock.calls[0][1].reduce((a, f) => a + Number(f[f.length - 2]), 0)).toBeCloseTo(2.02, 5);
        expect(caso.exportCsv.mock.calls[0][3]).toBe('minmax');
    });

    it('sin el permiso no se descarga', async () => {
        caso.descargar = false;
        render(vista());
        await screen.findByText('MUESTRA 1');
        expect(screen.queryByRole('button', { name: /Descargar|Otros/ })).toBeNull();
    });
});
