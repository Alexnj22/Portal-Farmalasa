// Sin leer no es cero (2026-12-27): en Inicio, «Solicitudes» decía «0 · Al día»
// cuando la lectura fallaba, y las demás baldosas hacían lo mismo.
import React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { baldosaDePendientes, leerPartes } from '@nucleo/utils/inicio';

const falla = new Set();
const ventas = { valor: true };
const FALLO = { data: null, error: { message: 'Failed to fetch' }, count: null };
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? FALLO : { data: [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) },
    functions: { invoke: async () => ({ data: null, error: null }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA', branchId: 1 }, hasPermission: (m) => m !== 'dash_sales' || ventas.valor, getScope: () => 'ALL', isSU: false };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { default: DashboardView } = await import('../../src/views/DashboardView');
const { useStaffStore } = await import('@nucleo/store/staffStore');

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    falla.clear(); ventas.valor = true;
    useStaffStore.setState({ branches: [{ id: 1, name: 'Salud 1', address: 'x', phone: '2' }], shifts: [], attendanceLoaded: false, announcements: [], holidays: [],
        employees: [{ id: 'e1', name: 'ANA LOPEZ', code: '1', branchId: 1, branch_id: 1, status: 'ACTIVO', attendance: [] }],
        loadAttendanceLastDays: async () => !falla.has('attendance') });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const abrir = async (tab) => { await act(async () => { render(<MemoryRouter initialEntries={[`/?tab=${tab}`]}><DashboardView openModal={() => {}} setView={() => {}} /></MemoryRouter>); }); await act(async () => { await new Promise((r) => setTimeout(r, 50)); }); };
/** La baldosa de la fila de números con ese rótulo. */
const baldosa = (rotulo) => screen.getAllByText(rotulo).map((e) => e.closest('.animate-kpi-enter')).find(Boolean);
const sinLeer = (rotulo) => {
    const b = baldosa(rotulo);
    expect(within(b).getByText('—'), rotulo).toBeTruthy();
    expect(within(b).getByText('No se pudo cargar'), rotulo).toBeTruthy();
    expect(within(b).queryByText(/^\$?0|Al día|Sin ausencias|sin comparación/), rotulo).toBeNull();
};

describe('portal: la fila de números de Inicio', () => {
    it('RRHH: solicitudes, ausencias y presentes', async () => {
        ['approval_requests', 'get_estados_de_personas', 'attendance'].forEach((x) => falla.add(x));
        await abrir('rrhh');
        ['Solicitudes pendientes', 'Ausencias activas', 'Presentes hoy'].forEach(sinLeer);
    });
    it('General: lo vendido', async () => {
        falla.add('branch_hourly_sales');
        await abrir('general');
        ['Vendido hoy', 'Ticket promedio'].forEach(sinLeer);
    });
    it('General sin ventas: solicitudes y alertas', async () => {
        ventas.valor = false; falla.add('approval_requests'); falla.add('inicio_alertas_operativas');
        await abrir('general');
        sinLeer('Solicitudes pendientes');
        expect(within(baldosa('Sucursales')).getByText('Alertas sin leer')).toBeTruthy();
        expect(screen.queryByText('Todo en orden')).toBeNull();
    });
    it('Comercial sin ventas: cotizaciones y facturas', async () => {
        ventas.valor = false; falla.add('cotizaciones'); falla.add('sales_invoices');
        await abrir('comercial');
        ['Cotizaciones activas', 'Monto cotizado', 'Facturas hoy', 'Facturado hoy'].forEach(sinLeer);
    });
    it('un cero leído sí se dice', async () => {
        await abrir('rrhh');
        expect(within(baldosa('Solicitudes pendientes')).getByText('Al día')).toBeTruthy();
        expect(within(baldosa('Ausencias activas')).getByText('Sin ausencias')).toBeTruthy();
    });
});

describe('app: las baldosas de Inicio', () => {
    const textos = { hay: 'por decidir', nada: 'Al día' };
    it('sin leer dice «—» y «No se pudo cargar»', () => {
        expect(baldosaDePendientes(0, true, textos)).toEqual({ valor: '—', apoyo: 'No se pudo cargar', fallo: true });
        expect(baldosaDePendientes(3, true, textos)).toMatchObject({ valor: '3', apoyo: 'puede haber más' });
        expect(baldosaDePendientes(0, false, textos)).toMatchObject({ valor: '0', apoyo: 'Al día' });
        expect(baldosaDePendientes(2, false, textos)).toMatchObject({ valor: '2', apoyo: 'por decidir' });
    });
    it('la lectura que falla se anota, y la que no se pide no cuenta como falla', async () => {
        const r = await leerPartes({ a: async () => 0, b: async () => { throw new Error('x'); }, c: false });
        expect(r).toEqual({ datos: { a: 0, b: null, c: null }, fallas: { b: true } });
    });
    const leer = (f) => readFileSync(`apps/mobile/componentes/inicio/${f}`, 'utf8');
    it('toda baldosa que depende de una lectura sabe si falló', () => {
        const filas = leer('Secciones.js').split('\n').filter((l) => l.includes('<Kpi '));
        expect(filas.length).toBeGreaterThan(9);
        // «Activos» sale de la plantilla con la que abrió la app.
        expect(filas.filter((l) => !/fallo=|\{\.\.\.b[A-Z]/.test(l)).map((l) => /rotulo="([^"]+)"/.exec(l)[1])).toEqual(['Activos']);
    });
    it('todo widget que lee lo suyo mira el error', () => {
        const mudos = ['comercial', 'general', 'operacion', 'reservas', 'rrhh', 'ventasPorHora'].flatMap((w) => leer(`widgets/${w}.js`).split('\n')
            .filter((l) => /\} = useDato\(/.test(l) && !/error/.test(l)).map((l) => /useDato\(\W*(\w[\w-]*)/.exec(l)[1]));
        // Éstos ya lo dicen de otro modo: sin dato, su texto cambia.
        expect(mudos).toEqual(['bolsas', 'por-vencer']);
    });
});
