// Si no se pudieron leer las ventas, el ajuste de Mín/Máx lo dice. Antes ponía
// «Última venta: Nunca», y con eso se decidía dejar de reponer un producto.
import React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
const PRODUCTO = { id: 10, nombre: 'ACETAMINOFEN', laboratorio_nombre: 'LAB' };
const respuestas = {};
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: respuestas[nombre] ?? null, error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) },
    functions: { invoke: async () => ({ data: null, error: null }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA' }, hasPermission: () => true, getScope: () => 'BRANCH' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { ModalConRanuras } = await import('../../src/views/dashboard/LanzadorSolicitud');
const { FormularioMinMax } = await import('../../src/views/dashboard/WidgetMinMaxRequest');

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    falla.clear();
    respuestas.buscar_productos_minmax = [PRODUCTO];
    respuestas.get_minmax_contexto_producto = { unidades_mes: 4, ultima_venta: '2026-12-20', existencia: 30, existencia_vencida: 0 };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const abrir = async () => {
    render(<MemoryRouter><ModalConRanuras icon={() => null} label="Mín/Máx" onClose={() => {}}>{() => <FormularioMinMax selectedErp={1} />}</ModalConRanuras></MemoryRouter>);
    fireEvent.change(await screen.findByPlaceholderText(/Buscar producto/), { target: { value: 'aceta' } });
    fireEvent.click(await screen.findByText('ACETAMINOFEN'));
    await screen.findByText(/Última venta/);
};

it('sin las ventas no dice «Nunca»: avisa, y al volver a intentar aparecen', async () => {
    falla.add('get_minmax_contexto_producto');
    await abrir();
    await screen.findByText(/No se pudieron leer las ventas ni la existencia/);
    expect(screen.queryByText('Nunca')).toBeNull();
    falla.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    await screen.findByText(/20 dic/);
    expect(screen.queryByText(/No se pudieron leer las ventas/)).toBeNull();
});

it('leído y sin ventas, sí dice «Nunca» y no avisa', async () => {
    respuestas.get_minmax_contexto_producto = { unidades_mes: 0, ultima_venta: null, existencia: 0, existencia_vencida: 0 };
    await abrir();
    await waitFor(() => expect(screen.getByText('Nunca')).toBeTruthy());
    expect(screen.queryByText(/No se pudieron leer las ventas/)).toBeNull();
});

it('la app usa el mismo aviso', () => {
    expect(readFileSync('apps/mobile/app/nueva/minmax.js', 'utf8')).toMatch(/ventas\?\.fallo \? \([\s\S]{0,120}AVISO_VENTAS_SIN_LEER/);
});
