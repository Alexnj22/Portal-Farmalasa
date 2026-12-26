// Un plan de vacaciones que no se pudo leer avisa y no ofrece generar otro.
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const CAIDA = { message: 'canceling statement due to statement timeout', code: '57014' };
let caida = null;
const consulta = (tabla) => {
    const r = tabla === caida ? { data: null, error: CAIDA } : { data: [], error: null };
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then' ? (ok) => Promise.resolve(r).then(ok) : q), apply: () => q });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta(''), removeChannel: () => {} } }));
const sesion = { user: { id: 'e1' }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { useStaffStore } = await import('@nucleo/store/staffStore');
const { default: VacationPlanView } = await import('../../src/views/VacationPlanView');

const inicial = useStaffStore.getState();
beforeEach(() => { caida = null; vi.spyOn(console, 'error').mockImplementation(() => {}); useStaffStore.setState(inicial, true); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const abrir = () => render(<MemoryRouter><VacationPlanView /></MemoryRouter>);

it.each(['vacation_plan_headers', 'vacation_plans'])('si no se lee %s avisa y no ofrece generar', async (tabla) => {
    caida = tabla;
    abrir();
    expect(await screen.findByText('No se pudo cargar el plan de vacaciones')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Generar propuesta/ })).toBeNull();
    caida = null;
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    expect(await screen.findByRole('button', { name: /Generar propuesta/ })).toBeTruthy();
});
it('los cambios pedidos que no se leyeron se dicen', async () => {
    caida = 'approval_requests';
    abrir();
    expect(await screen.findByText(/No se pudieron cargar los cambios de vacaciones/)).toBeTruthy();
});
it('al fallar no deja los planes del año anterior', async () => {
    await useStaffStore.getState().fetchVacationPlans(2026);
    useStaffStore.setState({ vacationPlans: [{ id: 1, year: 2026 }] });
    caida = 'vacation_plans';
    await useStaffStore.getState().fetchVacationPlans(2027);
    expect(useStaffStore.getState().vacationPlans).toEqual([]);
});
