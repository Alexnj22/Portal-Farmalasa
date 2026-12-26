// Sin las bolsas, las salidas o los cortes de hoy no se hace un corte: lo
// declarado saldría corto y daría un faltante que no existe.
import React from 'react';
import fs from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
let retiene = null; // retiene la lectura de `bolsas` hasta que se suelte
const respuestas = {};
const invocadas = [];
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(nombre === 'bolsas' ? retiene : null).then(() => falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: respuestas[nombre] ?? [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) },
    functions: { invoke: async (f, { body } = {}) => { invocadas.push({ f, ...body }); return { data: null, error: { message: 'x' } }; } } } }));
const sesion = { user: { id: 'e1', name: 'ANA', branchId: 1, branch_id: 1 }, hasPermission: () => true, getScope: () => 'BRANCH' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { default: MiCajaView } = await import('../../src/views/MiCajaView');
const { useStaffStore } = await import('@nucleo/store/staffStore');

const DIA = '2026-12-20';
beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    falla.clear(); retiene = null; invocadas.length = 0;
    useStaffStore.setState({ branches: [{ id: 1, name: 'La Popular' }] });
    Object.assign(respuestas, {
        caja_estado: { ok: true, abierta: true, turno_corriendo: true, dia: DIA, cortes: [] },
        bolsas: [{ id: 7, branch_id: 1, fecha: DIA, hora: '12:00:00', estado: 'ABIERTA', monto_inicial: 488.63 }],
        get_bolsas_saldos: [{ bolsa_id: 7, saldo: 488.63, salidas: 0, vales: 0 }],
        caja_vales_pendientes: [{ branch_id: 1, monto: 5 }],
    });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const campo = () => document.querySelector('[role="dialog"] input[inputmode="decimal"]') ?? screen.getByPlaceholderText('0.00');
const abrir = async () => {
    render(<MemoryRouter><MiCajaView /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /^Hacer corte$/i }, { timeout: 8000 }));
    await screen.findByText('Efectivo en la caja');
    fireEvent.change(campo(), { target: { value: '328.32' } });
    return () => screen.getAllByRole('button', { name: 'Hacer el corte' }).at(-1);
};

it.each([
    ['bolsas', 'las bolsas de hoy'], ['get_bolsas_saldos', 'las bolsas de hoy'],
    ['caja_vales_pendientes', 'las salidas sin anotar'], ['cortes_caja', 'los cortes de hoy'],
])('sin leer %s no corta y dice cuál faltó; al reintentar, corta con lo embolsado', async (que, nombre) => {
    falla.add(que);
    const boton = await abrir();
    expect(await screen.findByText(`No se pudo leer: ${nombre}. Sin eso no se puede hacer el corte.`)).toBeTruthy();
    expect(boton().disabled).toBe(true);
    fireEvent.click(boton());
    expect(invocadas.some((x) => x.f === 'hacer-corte-caja' && x.efectivo != null)).toBe(false);
    falla.clear();
    fireEvent.click(screen.getAllByRole('button', { name: 'Volver a intentar' }).at(-1));
    // El aviso no se quita mientras lee: el segundo toque caería en el efectivo.
    expect(screen.getByText(`No se pudo leer: ${nombre}. Sin eso no se puede hacer el corte.`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Leyendo…' }).disabled).toBe(true);
    await waitFor(() => expect(boton().disabled).toBe(false));
    fireEvent.click(boton());
    await waitFor(() => expect(invocadas.find((x) => x.f === 'hacer-corte-caja' && x.efectivo != null)?.efectivo).toBeCloseTo(816.95, 2));
}, 20000);

it('si no se pudieron revisar las preventas lo dice, sin apagar el botón', async () => {
    const boton = await abrir();
    await screen.findByText(/No se pudo revisar si hay preventas sin finalizar/);
    await waitFor(() => expect(boton().disabled).toBe(false));
}, 20000);

const cortes = () => invocadas.filter((x) => x.f === 'hacer-corte-caja' && x.efectivo != null);
it('si lo embolsado cambió con la pantalla abierta, no corta: lo muestra y pide confirmar otra vez', async () => {
    const boton = await abrir();
    await waitFor(() => expect(boton().disabled).toBe(false));
    respuestas.get_bolsas_saldos = [{ bolsa_id: 7, saldo: 388.63, salidas: 1, vales: 100 }];
    fireEvent.click(boton());
    await screen.findByText(/Lo embolsado hoy cambió de \$488\.63 a \$388\.63/);
    expect(cortes()).toEqual([]);
    fireEvent.click(boton());
    await waitFor(() => expect(cortes()).toHaveLength(1));
    expect(cortes()[0].efectivo).toBeCloseTo(716.95, 2);
}, 20000);

it('si al confirmar ya no se puede leer, no corta y dice cuál faltó', async () => {
    const boton = await abrir();
    await waitFor(() => expect(boton().disabled).toBe(false));
    falla.add('bolsas');
    fireEvent.click(boton());
    await screen.findByText(/No se pudo leer: las bolsas de hoy/);
    expect(cortes()).toEqual([]);
    expect(boton().disabled).toBe(true);
}, 20000);

it('si se cierra mientras revisa, no corta', async () => {
    const boton = await abrir();
    await waitFor(() => expect(boton().disabled).toBe(false));
    fireEvent.click(boton());
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancelar' }).at(-1));
    await new Promise((r) => setTimeout(r, 300));
    expect(cortes()).toEqual([]);
}, 20000);

it('cancelado mientras revisa y vuelto a abrir, la respuesta vieja no corta', async () => {
    const boton = await abrir();
    await waitFor(() => expect(boton().disabled).toBe(false));
    let soltar; retiene = new Promise((r) => { soltar = r; });
    fireEvent.click(boton());
    await screen.findByRole('button', { name: 'Revisando…' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancelar' }).at(-1));
    fireEvent.click(await screen.findByRole('button', { name: /^Hacer corte$/i }));
    await screen.findByText('Efectivo en la caja');
    soltar();
    await new Promise((r) => setTimeout(r, 400));
    expect(cortes()).toEqual([]);
}, 20000);

it('mientras revisa no se puede cambiar el efectivo contado', async () => {
    const boton = await abrir();
    await waitFor(() => expect(boton().disabled).toBe(false));
    let soltar; retiene = new Promise((r) => { soltar = r; });
    fireEvent.click(boton());
    await screen.findByRole('button', { name: 'Revisando…' });
    expect(campo().disabled).toBe(true);
    soltar();
    await waitFor(() => expect(cortes()).toHaveLength(1));
    expect(cortes()[0].efectivo).toBeCloseTo(816.95, 2);
}, 20000);

it('dos toques en el mismo instante hacen un solo corte', async () => {
    const boton = await abrir();
    await waitFor(() => expect(boton().disabled).toBe(false));
    const b = boton();
    act(() => { b.click(); b.click(); b.click(); });
    await waitFor(() => expect(cortes().length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 300));
    expect(cortes()).toHaveLength(1);
}, 20000);

it('la app usa la misma lectura y apaga el botón hasta tenerla', () => {
    const app = fs.readFileSync('apps/mobile/app/hacer-corte.js', 'utf8');
    expect(app).toContain('useParaElCorte({');
    expect(app).toMatch(/deshabilitado=\{ocupado \|\| !valido \|\| !paraCortar\.listo/);
    expect(app).toContain('avisoSinLeerParaElCorte(paraCortar.falta)');
    // Y relee antes de cortar.
    expect(app).toContain('value={efectivo} editable={!ocupado}');
    // Un solo corte aunque se confirme dos veces.
    expect(app).toMatch(/if \(cortando\.current\) return;\s+cortando\.current = true;/);
    expect(app.indexOf('paraCortar.comprobar()')).toBeGreaterThan(0);
    expect(app.indexOf('paraCortar.comprobar()')).toBeLessThan(app.indexOf('await hacerCorte('));
});
