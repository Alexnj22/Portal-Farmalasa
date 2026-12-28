import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Lo que se liga del histórico: qué cae en cada lista, y qué se manda al guardar.

const datos = vi.hoisted(() => ({ ligar: vi.fn(async () => ({ data: null, error: null })), corregir: vi.fn(async () => ({ data: null, error: null })), productos: [], minmax: [] }));
vi.mock('@nucleo/data/historico', () => ({
    leerProductosDelHistorico: vi.fn(async () => (datos.falla ? { data: null, error: { message: 'x' } } : { data: datos.productos, error: null })),
    leerMinMaxHistorico: vi.fn(async () => ({ data: datos.minmax, error: null })),
    leerProductoHistorico: vi.fn(async () => ({ data: { meses: [], compras: [] }, error: null })),
    ligarProductoHistorico: datos.ligar,
    corregirMinMaxHistorico: datos.corregir,
}));

vi.mock('../../src/components/common/BuscadorDeProducto', () => ({ default: ({ onElegir }) => <button onClick={() => onElegir({ id: 99, nombre: 'OTRO' })}>elegir otro</button> }));

const { default: TabProductos } = await import('../../src/views/datosanteriores/TabProductos');
const { default: TabPorAgregar } = await import('../../src/views/datosanteriores/TabPorAgregar');
const p = (id, estado, extra) => ({ id, estado, nombre: `MUESTRA ${id}`, venta_mes: 5, unidades_mes: 2, costo: 1, precio: 2, factor: 10, product_id: estado === 'sin_producto' ? null : 40 + id, producto: `CATALOGO ${id}`, vigente: true, ...extra });
const m = (id, extra) => ({ id, product_id: id, nombre: `AGREGAR ${id}`, origen: 'referencia', sucursales: 5, min: 1, max: 4, min_calc: 1, max_calc: 4, costo: 2, ...extra });
const nada = () => {};

beforeEach(() => {
    datos.ligar.mockClear(); datos.corregir.mockClear();
    datos.falla = false;
    datos.productos = [p(1, 'por_confirmar'), p(2, 'segura'), p(3, 'sin_producto'), p(4, 'por_confirmar', { venta_mes: 0 })];
    datos.minmax = [m(1), m(2, { origen: 'ventas' })];
});
afterEach(cleanup);

describe('Datos anteriores', () => {
    it('Por confirmar: sólo lo pendiente con venta, y confirma con su unidad', async () => {
        const onCambio = vi.fn();
        render(<TabProductos pestana="confirmar" texto="" version={0} onCambio={onCambio} />);
        fireEvent.click(await screen.findByText('MUESTRA 1'));
        for (const n of [2, 3, 4]) expect(screen.queryByText(`MUESTRA ${n}`)).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));
        await waitFor(() => expect(datos.ligar).toHaveBeenCalledWith(1, 41, 10, false));
        await waitFor(() => expect(onCambio).toHaveBeenCalled());
    });

    it('sin la unidad no se confirma hasta elegirla', async () => {
        datos.productos = [p(1, 'por_confirmar', { factor: null })];
        render(<TabProductos pestana="confirmar" texto="" version={0} onCambio={nada} />);
        fireEvent.click(await screen.findByText('MUESTRA 1'));
        const confirmar = await screen.findByRole('button', { name: 'Confirmar' });
        expect(confirmar.disabled).toBe(true);
        fireEvent.click(screen.getByText('Es la misma'));
        fireEvent.click(confirmar);
        await waitFor(() => expect(datos.ligar).toHaveBeenCalledWith(1, 41, 1, false));
    });

    it('al cambiar de producto no arrastra la unidad del anterior', async () => {
        render(<TabProductos pestana="confirmar" texto="" version={0} onCambio={nada} />);
        fireEvent.click(await screen.findByText('MUESTRA 1'));
        fireEvent.click(await screen.findByRole('button', { name: 'Cambiar' }));
        fireEvent.click(screen.getByText('elegir otro'));
        await screen.findByText('OTRO');
        expect(screen.getByRole('button', { name: 'Confirmar' }).disabled).toBe(true);
        fireEvent.click(screen.getByText('Es la misma'));
        fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
        await waitFor(() => expect(datos.ligar).toHaveBeenCalledWith(1, 99, 1, false));
    });

    it('si la lectura falla no dice cero, y se puede volver a pedir', async () => {
        datos.falla = true;
        render(<TabProductos pestana="confirmar" texto="" version={0} onCambio={nada} />);
        const otra = await screen.findByRole('button', { name: 'Volver a intentar' });
        expect(screen.queryByText(/0 productos/)).toBeNull();
        datos.falla = false;
        fireEvent.click(otra);
        await screen.findByText('MUESTRA 1');
        expect(screen.queryByRole('button', { name: 'Volver a intentar' })).toBeNull();
    });

    it('Sin producto: sólo lo que no está en el catálogo', async () => {
        render(<TabProductos pestana="sin" texto="" version={0} onCambio={nada} />);
        await screen.findByText('MUESTRA 3');
        expect(screen.queryByText('MUESTRA 1')).toBeNull();
    });

    it('Por agregar: guarda el Mín/Máx y no deja un máximo menor', async () => {
        render(<TabPorAgregar texto="" version={0} onCambio={nada} />);
        fireEvent.click(await screen.findByText('AGREGAR 1'));
        expect(screen.queryByText('AGREGAR 2')).toBeNull();
        const guardar = await screen.findByRole('button', { name: 'Guardar' });
        fireEvent.change(document.querySelector('input[name="max"]'), { target: { value: '0' } });
        expect(guardar.disabled).toBe(true);
        fireEvent.change(document.querySelector('input[name="max"]'), { target: { value: '8' } });
        fireEvent.click(guardar);
        await waitFor(() => expect(datos.corregir).toHaveBeenCalledWith(1, 1, 8));
    });
});
