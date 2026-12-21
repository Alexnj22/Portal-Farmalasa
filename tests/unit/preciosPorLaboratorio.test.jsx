import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';

// Precios por laboratorio (2026-12-19): el resumen lista lo que está por
// revisar, una excepción se confirma con motivo o se alinea con vista previa
// (la acción `regla` de `precios-catalogo` con la regla vacía), y el margen
// mínimo sólo avisa.

const PROPUESTA = [
    { laboratorio_id: 7, laboratorio: 'Lab Siete', productos: 4, por_revisar: 3, confirmadas: 1,
      propuesta: { descuento_1: { valor: 5, siguen: 3 } }, regla: { id: 1, descuento_1: 5, vip: 10 } },
    { laboratorio_id: 9, laboratorio: 'Lab Nueve', productos: 2, por_revisar: 0, confirmadas: 2, propuesta: null, regla: null },
];
const EXCEPCIONES = [
    { id: 11, product_id: 501, descuento_1: 8, vip: null, clinica: null, mayoreo: null, premium: null,
      excepcion_estado: 'por_revisar', motivo: null, products: { nombre: 'Jarabe X', laboratorio_id: 7 } },
];
const confirmarExcepcion = vi.fn(async () => ({ ok: true, error: null }));
const reglaDePrecios = vi.fn(async (_d, _r, aplicar) => ({ data: aplicar ? { cambian: 2 } : { cambian: 2, sin_cambio: 1, saltados: [] }, error: null }));
const appendAuditLog = vi.fn();

vi.mock('@nucleo/data/preciosLaboratorio', () => ({
    leerPropuestaPorLaboratorio: vi.fn(async (id) => ({ data: id ? PROPUESTA.filter((p) => p.laboratorio_id === id) : PROPUESTA, error: null })),
    leerExcepciones: vi.fn(async () => ({ data: EXCEPCIONES, error: null })),
    leerHistorialDePrecios: vi.fn(async () => ({ data: [{ id: 1, objeto: 'regla', product_id: 777, accion: 'quitar', antes: { descuento_1: 8 }, despues: null, motivo: null, por: null, created_at: '2026-12-21T15:00:00Z' }], error: null })),
    leerMargenMinimo: vi.fn(async () => ({ data: { margen_minimo: 10 }, error: null })),
    guardarMargenMinimo: vi.fn(async () => ({ ok: true, error: null })),
    confirmarExcepcion: (...a) => confirmarExcepcion(...a),
}));
vi.mock('@nucleo/data/precios', () => ({
    reglaDePrecios: (...a) => reglaDePrecios(...a),
    reglaDeLaboratorio: vi.fn(async () => null),
    verPrecios: vi.fn(), vistaPreviaPrecios: vi.fn(), guardarPrecios: vi.fn(),
    laboratoriosParaReglas: vi.fn(async () => []), historialDePrecios: vi.fn(async () => []),
}));
vi.mock('@nucleo/data/compras', () => ({ fetchNombresDeProductos: vi.fn(async () => new Map([['777', 'Producto ya alineado']])) }));
vi.mock('@nucleo/store/staffStore', () => {
    const estado = { employees: [], appendAuditLog: (...a) => appendAuditLog(...a) };
    const useStaffStore = (sel) => (sel ? sel(estado) : estado);
    useStaffStore.getState = () => estado;
    return { useStaffStore };
});

const { ResumenDePreciosPorLaboratorio, PreciosDelLaboratorio } = await import('../../src/views/productos/PreciosPorLaboratorio');

beforeEach(() => { confirmarExcepcion.mockClear(); reglaDePrecios.mockClear(); appendAuditLog.mockClear(); });

describe('Precios por laboratorio', () => {
    it('el resumen muestra el margen y sólo los laboratorios por revisar', async () => {
        const onElegir = vi.fn();
        render(<ResumenDePreciosPorLaboratorio onElegir={onElegir} />);
        await act(async () => {});
        expect(screen.getByText('Margen mínimo 10 %')).toBeTruthy();
        expect(screen.getAllByText('Lab Siete').length).toBeGreaterThan(0);
        expect(screen.queryByText('Lab Nueve')).toBeNull();
        fireEvent.click(screen.getAllByText('Lab Siete')[0]);
        expect(onElegir).toHaveBeenCalledWith(expect.objectContaining({ laboratorio_id: 7 }));
    });

    it('confirmar pide un motivo', async () => {
        render(<PreciosDelLaboratorio laboratorioId={7} nombre="Lab Siete" inicial="excepciones" />);
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
        const boton = screen.getAllByRole('button', { name: 'Confirmar' }).at(-1);
        expect(boton.disabled).toBe(true);
        fireEvent.change(screen.getByLabelText('Por qué lleva otro precio'), { target: { value: 'precio de la zona' } });
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirmar' }).at(-1));
        await act(async () => {});
        expect(confirmarExcepcion).toHaveBeenCalledWith(11, 'precio de la zona');
    });

    it('alinear muestra la vista previa y aplica la regla vacía', async () => {
        render(<PreciosDelLaboratorio laboratorioId={7} nombre="Lab Siete" inicial="excepciones" />);
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: 'Alinear' }));
        await act(async () => {});
        expect(reglaDePrecios).toHaveBeenLastCalledWith({ product_id: 501 },
            { descuento_1: null, vip: null, clinica: null, mayoreo: null, premium: null }, false);
        expect(screen.getByText(/Toma la regla del laboratorio \(Público 5 % · Preferente 10 %\) y sus precios cambian/)).toBeTruthy();
        fireEvent.click(screen.getAllByRole('button', { name: 'Alinear' }).at(-1));
        await act(async () => {});
        expect(reglaDePrecios).toHaveBeenLastCalledWith({ product_id: 501 }, expect.any(Object), true);
        expect(appendAuditLog).toHaveBeenCalledWith('PRECIOS_EXCEPCION_ALINEAR', '501', expect.any(Object));
    });

    it('el historial nombra un producto ya alineado por su id', async () => {
        render(<PreciosDelLaboratorio laboratorioId={7} nombre="Lab Siete" inicial="historial" />);
        await act(async () => {});
        expect(screen.getByText(/Alineado a la regla del laboratorio · Producto ya alineado/)).toBeTruthy();
        expect(screen.getByText(/Público sin regla \(antes 8 %\)/)).toBeTruthy();
    });
});
