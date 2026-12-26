// Una pantalla cuya parte del store no se descargó avisa y deja volver a
// intentar. Antes Horarios se quedaba cargando y las demás decían «no hay nada».
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const vacio = () => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then' ? (ok) => Promise.resolve({ data: [], error: null, count: 0 }).then(ok) : q), apply: () => q });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({
    supabase: { from: () => vacio(), rpc: () => vacio(), channel: () => vacio(), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, storage: { from: () => vacio() } },
}));
const permisos = { user: { id: 'e1', branchId: 1 }, hasPermission: () => true, getScope: () => 'ALL', rolePerms: {} };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => permisos }));

const { useStaffStore } = await import('@nucleo/store/staffStore');
const { porcionDiferida, SOLICITUDES, PLANILLA, PLAN_VACACIONES, CONTEO_INVENTARIO, PRACTICANTES } = await import('@nucleo/store/porcionesDiferidas');
const inicial = useStaffStore.getState();
const SIN_BAJAR = 'Failed to fetch dynamically imported module: /assets/x.js';

let baja;
const cortar = (p, real = {}) => {
    baja = vi.fn(async () => { throw new TypeError(SIN_BAJAR); });
    const api = [useStaffStore.setState, useStaffStore.getState, useStaffStore];
    useStaffStore.setState(porcionDiferida(() => baja().then(() => () => real), p.estado, p.acciones, [], { lecturas: p.lecturas })(...api));
};
beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useStaffStore.setState({ ...inicial, branches: [{ id: 1, name: 'Salud 1' }], employees: [{ id: 'e1', name: 'ANA', branchId: 1, status: 'ACTIVO' }] }, true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const abrir = async (ruta) => {
    const { default: Vista } = await ruta();
    render(<MemoryRouter><Vista openModal={() => {}} /></MemoryRouter>);
};

describe('lecturas de una porción que no se descargó', () => {
    it.each([
        ['solicitudes', SOLICITUDES, 'fetchRequests'], ['planilla', PLANILLA, 'fetchPayrollPeriods'],
        ['vacaciones', PLAN_VACACIONES, 'fetchVacationPlans'], ['conteos', CONTEO_INVENTARIO, 'fetchConteosInventario'],
        ['practicantes', PRACTICANTES, 'fetchPracticantes'],
    ])('%s: no lanza, deja el error y al volver a leer lo quita', async (_, p, accion) => {
        cortar(p, { [accion]: async () => ['fila'] });
        const clave = p.lecturas[accion];
        expect(await useStaffStore.getState()[accion]()).toEqual([]);
        expect(useStaffStore.getState()[clave]).toBeTruthy();
        baja.mockResolvedValue(null);
        expect(await useStaffStore.getState()[accion]()).toEqual(['fila']);
        expect(useStaffStore.getState()[clave]).toBeNull();
    });

    it.each([
        ['Solicitudes', SOLICITUDES, () => import('../../src/views/RequestsView'), 'No se pudieron cargar las solicitudes'],
        ['Planilla', PLANILLA, () => import('../../src/views/PayrollView'), 'No se pudo cargar la planilla'],
        ['Vacaciones', PLAN_VACACIONES, () => import('../../src/views/VacationPlanView'), 'No se pudo cargar el plan de vacaciones'],
    ])('%s avisa y vuelve a intentar', async (_, p, ruta, titulo) => {
        cortar(p);
        await abrir(ruta);
        expect(await screen.findByText(titulo)).toBeTruthy();
        const antes = baja.mock.calls.length;
        fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
        await vi.waitFor(() => expect(baja.mock.calls.length).toBeGreaterThan(antes));
    }, 20000);

    it('Horarios deja de cargar y avisa', async () => {
        const fetchWeekRosters = vi.fn(async () => { throw new TypeError(SIN_BAJAR); });
        useStaffStore.setState({ fetchWeekRosters });
        await abrir(() => import('../../src/views/SchedulesView'));
        expect(await screen.findByText('No se pudieron cargar los horarios')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
        await vi.waitFor(() => expect(fetchWeekRosters).toHaveBeenCalledTimes(2));
    }, 20000);
});
