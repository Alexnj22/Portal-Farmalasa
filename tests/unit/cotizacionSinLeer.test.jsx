// Sin los precios un producto entraría en $0.00, y sin los productos que ya
// tiene, guardar una cotización los borraría. Ninguna de las dos se permite.
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
const respuestas = {};
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: respuestas[nombre] ?? [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) },
    functions: { invoke: async () => ({ data: null, error: { message: 'x' } }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA', branchId: 1, branch_id: 1 }, hasPermission: () => true, getScope: () => 'BRANCH' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { default: CotizacionesView } = await import('../../src/views/CotizacionesView');
const COT = { id: 3, numero: 'COT-3', fecha: '2026-12-20', customer_name: 'CLIENTE DE PRUEBA', document_type: 'COF', payment_type: 'EFECTIVO', status: 'ACTIVA', total: 10, branch_id: 1 };

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    falla.clear(); localStorage.clear();
    Object.assign(respuestas, { cotizaciones: [COT], product_precios: [{ product_id: 5, id_presentacion: 1, descripcion: 'x10', vineta: 2.5, presentaciones: { tipo: 'CAJA' } }] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('sin los precios lo dice y no deja agregar; al volver a intentar, sí', async () => {
    falla.add('product_precios');
    render(<MemoryRouter><CotizacionesView /></MemoryRouter>);
    fireEvent.click((await screen.findAllByRole('button', { name: /Nueva/ }))[0]);
    await screen.findByText(/No se pudieron leer los precios/);
    const buscador = () => screen.getByText('Buscar y agregar producto...').closest('[aria-disabled], button, [role="combobox"]');
    expect(buscador().matches('[aria-disabled="true"], :disabled')).toBe(true);
    falla.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    await waitFor(() => expect(screen.queryByText(/No se pudieron leer los precios/)).toBeNull());
    await waitFor(() => expect(buscador()?.matches('[aria-disabled="true"], :disabled') ?? false).toBe(false));
});

it('sin sus productos no se abre para editar', async () => {
    render(<MemoryRouter><CotizacionesView /></MemoryRouter>);
    const editar = (await screen.findAllByRole('button', { name: 'Editar' }))[0];
    falla.add('cotizacion_items');
    fireEvent.click(editar);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Editar Cotización')).toBeNull();
    falla.clear();
    fireEvent.click(editar);
    await screen.findAllByText('Editar Cotización');
});
