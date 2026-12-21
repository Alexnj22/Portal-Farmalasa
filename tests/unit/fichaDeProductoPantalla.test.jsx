import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';

// La ficha del producto en Productos (2026-12-21): crea con un toque si no hay
// iguales, frena si el nombre o el código ya existen, y las banderas se
// prenden y apagan con su fila.

const OPCIONES = {
    laboratorios: [{ value: '3', label: '3- SOL Y ESENC' }], proveedores: [],
    presentaciones: [{ value: '1', label: 'UNIDAD' }], categorias: [], erp_conectado: true,
};
const revisarFicha = vi.fn();
const crearProducto = vi.fn(async () => ({ data: { ficha: { id: 900, nombre: 'PRUEBA X 10 ML' } }, error: null }));
const appendAuditLog = vi.fn();

vi.mock('@nucleo/data/fichaProducto', () => ({
    opcionesDeFicha: vi.fn(async () => ({ data: OPCIONES, error: null })),
    verFicha: vi.fn(), guardarFicha: vi.fn(), agregarPresentacion: vi.fn(), ocultarPresentacion: vi.fn(),
    agregarCodigo: vi.fn(), quitarCodigo: vi.fn(),
    revisarFicha: (...a) => revisarFicha(...a),
    crearProducto: (...a) => crearProducto(...a),
}));
vi.mock('@nucleo/data/srs', () => ({ aplicarPrincipiosDeSrs: vi.fn() }));
vi.mock('../../src/views/productos/BuscarEnSrs', () => ({ default: () => null }));
vi.mock('@nucleo/store/staffStore', () => {
    const estado = { employees: [], appendAuditLog: (...a) => appendAuditLog(...a) };
    const useStaffStore = (sel) => (sel ? sel(estado) : estado);
    useStaffStore.getState = () => estado;
    return { useStaffStore };
});

const { default: FichaDeProducto } = await import('../../src/views/productos/FichaDeProducto');
const { saveDraft } = await import('@nucleo/utils/draftUtils');
const { CLAVE_BORRADOR_PRODUCTO, PRODUCTO_NUEVO } = await import('@nucleo/utils/fichaDeProducto');
// El laboratorio llega por el borrador: elegirlo en el LiquidSelect no es lo que se prueba.
const conLaboratorio = () => saveDraft(CLAVE_BORRADOR_PRODUCTO, { ...PRODUCTO_NUEVO, laboratorio: '3' });

const llenar = async () => {
    fireEvent.change(screen.getByLabelText(/^Nombre/i), { target: { value: 'PRUEBA X 10 ML' } });
    const costo = screen.getByLabelText(/^Costo/i);
    const regular = screen.getByLabelText(/^Regular/i);
    fireEvent.change(costo, { target: { value: '1.20' } });
    fireEvent.change(regular, { target: { value: '2.00' } });
};

beforeEach(() => { revisarFicha.mockReset(); crearProducto.mockClear(); appendAuditLog.mockClear(); localStorage.clear(); });

describe('Ficha del producto (producción)', () => {
    it('las banderas se prenden y apagan con su fila', async () => {
        await act(async () => { render(<FichaDeProducto onCerrar={() => {}} />); });
        const lote = screen.getByRole('button', { name: /Lleva lote/ });
        expect(lote.getAttribute('aria-pressed')).toBe('false');
        fireEvent.click(lote);
        expect(lote.getAttribute('aria-pressed')).toBe('true');
    });

    it('no crea si ya existe uno igual', async () => {
        conLaboratorio();
        revisarFicha.mockResolvedValue({ data: { problemas: [], iguales: [{ id: 457, nombre: 'ACEITE X', por: 'codigo' }], parecidos: [] }, error: null });
        await act(async () => { render(<FichaDeProducto onCerrar={() => {}} />); });
        await llenar();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Crear producto/ })); });
        expect(revisarFicha).toHaveBeenCalled();
        expect(crearProducto).not.toHaveBeenCalled();
        expect(screen.getAllByText(/Ya existe: ACEITE X \(codigo\)/).length).toBeGreaterThan(0);
    });

    it('sin iguales, crea y anota', async () => {
        conLaboratorio();
        revisarFicha.mockResolvedValue({ data: { problemas: [], iguales: [], parecidos: [] }, error: null });
        const onGuardado = vi.fn(); const onCerrar = vi.fn();
        await act(async () => { render(<FichaDeProducto onCerrar={onCerrar} onGuardado={onGuardado} />); });
        await llenar();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Crear producto/ })); });
        expect(crearProducto).toHaveBeenCalledTimes(1);
        expect(appendAuditLog).toHaveBeenCalledWith('PRODUCTO_CREADO', '900', expect.anything());
        expect(onGuardado).toHaveBeenCalled();
        expect(onCerrar).toHaveBeenCalled();
    });
});
