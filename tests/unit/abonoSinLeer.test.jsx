// Si no se pudieron leer las otras cuentas del cliente o la lista de POS, la
// pantalla lo dice: antes parecía que el cliente sólo debía esa cuenta, y el
// pago con tarjeta podía entrar sin decir en qué POS se cobró.
import React from 'react';
import fs from 'node:fs';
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

const { default: CuentasPorCobrarView } = await import('../../src/views/CuentasPorCobrarView');
const { estadoDelCobro } = await import('@nucleo/utils/abonoDeCredito');
const { useStaffStore } = await import('@nucleo/store/staffStore');

const A = { id: 11, branch_id: 1, credito: 501, documento: 'F-1', fecha: '2026-12-20', cliente: 'CLIENTE DE PRUEBA', total: 20, abonado: 0, saldo: 20, customer_id: 9 };
const B = { ...A, id: 12, credito: 502, documento: 'F-2', saldo: 30, total: 30 };
beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    falla.clear(); localStorage.clear();
    useStaffStore.setState({ branches: [{ id: 1, name: 'La Popular' }], employees: [] });
    Object.assign(respuestas, { creditos_de_clientes: [A], creditos_del_cliente: [A, B], pos_proveedores: [{ codigo: 'x', nombre: 'POS DE PRUEBA' }] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const abrir = async () => {
    render(<MemoryRouter><CuentasPorCobrarView /></MemoryRouter>);
    fireEvent.click((await screen.findAllByRole('button', { name: /^(Cobrar|Abonar|Registrar)/ }))[0]);
    return screen.findByRole('dialog');
};

it('sin las otras cuentas lo dice, y al volver a intentar aparecen', async () => {
    falla.add('creditos_del_cliente');
    const d = await abrir();
    await screen.findByText(/No se pudieron leer las otras cuentas del cliente/);
    falla.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    // El aviso no se quita mientras lee: lo de abajo subiría y el segundo toque caería en otro botón.
    expect(screen.getByText(/No se pudieron leer las otras cuentas del cliente/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Leyendo…' }).disabled).toBe(true);
    await waitFor(() => expect(d.textContent).toContain('Tiene 2 créditos en esta sucursal'));
    expect(screen.queryByText(/No se pudieron leer/)).toBeNull();
});

it('con todo leído no aparece ningún aviso', async () => {
    const d = await abrir();
    await waitFor(() => expect(d.textContent).toContain('Tiene 2 créditos en esta sucursal'));
    expect(d.textContent).not.toMatch(/No se pud/);
});

const papel = { forma: 'Transferencia', montoDoc: '20', reparto: { 11: '20' }, creditos: [A], hayArchivo: true, lectura: { veredicto: 'OK' } };
it('con un papel no se cobra sin las otras cuentas; en efectivo sí', () => {
    expect(estadoDelCobro(papel).listo).toBe(true);
    const e = estadoDelCobro({ ...papel, cuentasLeidas: false });
    expect([e.listo, e.sinLeer, !!e.falta]).toEqual([false, 'cuentas', true]);
    const efectivo = { forma: 'Efectivo', reparto: { 11: '20' }, creditos: [A], cuentasLeidas: false, posLeidos: false };
    expect(estadoDelCobro(efectivo).listo).toBe(true);
    expect(estadoDelCobro({ ...efectivo, repartir: true }).listo).toBe(false);
});

it('sin la lista de POS no se cobra con tarjeta; con transferencia sí', () => {
    const e = estadoDelCobro({ ...papel, forma: 'Tarjeta', posLeidos: false });
    expect([e.listo, e.sinLeer]).toEqual([false, 'pos']);
    expect(estadoDelCobro({ ...papel, forma: 'Tarjeta' }).listo).toBe(true);
    expect(estadoDelCobro({ ...papel, posLeidos: false }).listo).toBe(true);
});

// La app no se monta aquí: se mira su código, como en `corteSinLeer`.
const app = (f) => fs.readFileSync(`apps/mobile/app/${f}`, 'utf8');
it('app: revisar no es hacer el corte, y al salir no se queda el aviso', () => {
    const c = app('hacer-corte.js');
    const orden = ["trabajando('Revisando…')", 'paraCortar.comprobar()', "trabajando('Haciendo el corte…')", 'await hacerCorte('].map((x) => c.indexOf(x));
    expect(orden).toEqual([...orden].sort((x, y) => x - y));
    expect(orden[0]).toBeGreaterThan(0);
    expect(c).toMatch(/revisando\.current\) cerrarProgreso\(\)/);
});
it('app: editar una cotización sin sus productos tiene título y deja reintentar', () => {
    expect(app('cotizacion/nueva.js')).toMatch(/PantallaSinDato titulo="Editar cotización"[\s\S]{0,120}onReintentar/);
});
