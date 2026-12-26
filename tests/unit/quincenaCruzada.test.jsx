// Las filas de una quincena nunca salen bajo el nombre de otra.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import * as planilla from '@nucleo/utils/planilla';
import { documentoDeBoletas } from '@nucleo/utils/boletaDePapel';
import { documentoDePlanilla } from '@nucleo/utils/planillaDePapel';

// Una consulta que recuerda su `eq('period_id', …)`; los borrados se pueden retener.
let retener = null;
const escritas = [];
const consulta = (tabla) => {
    const f = {};
    const q = new Proxy(() => {}, {
        get: (_, k) => {
            if (k === 'then') return (ok, mal) => (f.delete && tabla === 'payroll_entries' && retener ? retener : Promise.resolve()).then(() => ({ data: tabla === 'payroll_entries' && !f.delete && !f.insert && !f.fijas ? [{ id: `f-${f.period_id}`, period_id: f.period_id, employee_id: 'e1', net_pay: 200, status: 'PENDING', employee: null }] : [], error: null, count: 0 })).then(ok, mal);
            return (...a) => { if (k === 'eq') f[a[0]] = a[1]; if (k === 'neq') f.fijas = true; if (k === 'delete') f.delete = true; if (k === 'insert' || k === 'upsert') { f.insert = true; if (tabla === 'payroll_entries') escritas.push(...[].concat(a[0])); } return q; };
        },
    });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: (t) => consulta(t), rpc: (t) => consulta(t), channel: () => consulta(''), removeChannel: () => {} } }));
const sesion = { user: { id: 'e1' }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { useStaffStore } = await import('@nucleo/store/staffStore');
const { default: PayrollView } = await import('../../src/views/PayrollView');
const periodo = (id, name, start_date, end_date) => ({ id, name, status: 'DRAFT', period_type: 'QUINCENA', start_date, end_date });
const A = periodo('A', 'Quincena A', '2026-12-01', '2026-12-15'), B = periodo('B', 'Quincena B', '2026-12-16', '2026-12-31');
const inicial = useStaffStore.getState();

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    escritas.length = 0; retener = null;
    useStaffStore.setState({ ...inicial, payrollPeriods: [A, B], fetchPayrollPeriods: async () => [A, B], appendAuditLog: async () => {}, branches: [{ id: 1, name: 'Salud 1' }],
        employees: [{ id: 'e1', name: 'ANA LOPEZ', code: '1', branchId: 1, branch_id: 1, status: 'ACTIVO', base_salary: 400, salario_conocido: true, contrato_conocido: true, contract_type: 'INDEFINIDO', hire_date: '2020-01-01', hireDate: '2020-01-01' }] }, true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('generar una quincena y elegir otra', () => {
    it('se quedan las filas de la elegida, y lo guardado es de la generada', async () => {
        await useStaffStore.getState().fetchPayrollEntries('A');
        let soltar; retener = new Promise((r) => { soltar = r; });
        const genera = useStaffStore.getState().generatePayrollEntries('A');
        await new Promise((r) => setTimeout(r, 50));
        await useStaffStore.getState().fetchPayrollEntries('B');
        soltar(); await genera;
        expect(useStaffStore.getState().payrollEntries.map((e) => e.period_id)).toEqual(['B']);
        expect(escritas.length).toBeGreaterThan(0);
        expect(escritas.every((e) => e.period_id === 'A')).toBe(true);
    });
    it('la pantalla no ofrece papeles ni CSV con filas de otra', async () => {
        render(<MemoryRouter><PayrollView openModal={() => {}} /></MemoryRouter>);
        fireEvent.click(await screen.findByText('Quincena B'));
        expect(await screen.findByRole('button', { name: 'CSV Banco' })).toBeTruthy();
        act(() => useStaffStore.setState({ payrollEntries: [{ id: 'f-A', period_id: 'A', employee_id: 'e1', net_pay: 200, employee: { name: 'ANA' } }] }));
        for (const name of ['CSV Banco', 'Todas las Boletas', 'Planilla Global', 'Aprobar']) expect(screen.queryByRole('button', { name })).toBeNull();
    });
    it('volver a la que se está generando no ofrece papeles ni aprobar a medias', async () => {
        render(<MemoryRouter><PayrollView openModal={() => {}} /></MemoryRouter>);
        fireEvent.click(await screen.findByText('Quincena A'));
        await screen.findByRole('button', { name: 'CSV Banco' });
        let soltar; retener = new Promise((r) => { soltar = r; });
        let genera; act(() => { genera = useStaffStore.getState().generatePayrollEntries('A'); });
        fireEvent.click(screen.getByText('Quincena B'));
        fireEvent.click(screen.getByText('Quincena A'));
        await act(async () => { await useStaffStore.getState().fetchPayrollEntries('A'); });
        for (const name of ['CSV Banco', 'Todas las Boletas', 'Planilla Global', 'Aprobar']) expect(screen.queryByRole('button', { name })).toBeNull();
        await act(async () => { soltar(); await genera; });
        expect(await screen.findByRole('button', { name: 'CSV Banco' })).toBeTruthy();
    });
    it('mientras lee las filas no ofrece generar, como si estuviera vacía', async () => {
        useStaffStore.setState({ fetchPayrollEntries: async () => [] });
        render(<MemoryRouter><PayrollView openModal={() => {}} /></MemoryRouter>);
        fireEvent.click(await screen.findByText('Quincena A'));
        act(() => useStaffStore.setState({ isLoadingPayroll: true, payrollEntries: [] }));
        expect(screen.queryByRole('button', { name: 'Generar Planilla' })).toBeNull();
        act(() => useStaffStore.setState({ isLoadingPayroll: false }));
        expect(await screen.findByRole('button', { name: 'Generar Planilla' })).toBeTruthy();
    });
    it('aprobar una y elegir otra no deja aprobada a la otra', async () => {
        let soltar;
        useStaffStore.setState({ updatePayrollPeriodStatus: () => new Promise((r) => { soltar = r; }) });
        render(<MemoryRouter><PayrollView openModal={() => {}} /></MemoryRouter>);
        fireEvent.click(await screen.findByText('Quincena A'));
        fireEvent.click(await screen.findByRole('button', { name: 'Aprobar' }));
        const botones = screen.getAllByRole('button', { name: /^(Confirmar|Aprobar|Sí)/i });
        fireEvent.click(botones.at(-1));
        expect(soltar).toBeTypeOf('function');
        fireEvent.click(screen.getByText('Quincena B'));
        await act(async () => { soltar(); });
        expect(screen.queryByRole('button', { name: 'Marcar Pagada' })).toBeNull();
    });
});

it('ningún papel ni el CSV sale con filas de otra quincena', () => {
    const fila = { period_id: 'A', employee: {}, net_pay: 1 };
    for (const arma of [() => planilla.csvDelBanco([fila], { cuentasVisibles: true, periodo: B }), () => documentoDeBoletas([fila], B, []), () => documentoDePlanilla([fila], B, [])])
        expect(arma).toThrow('Estos pagos son de otra quincena');
    expect(planilla.csvDelBanco([fila], { cuentasVisibles: true, periodo: A })).toContain('1.00');
});

it('planes de vacaciones: una respuesta vieja no pisa a la del año elegido', async () => {
    const datos = await import('@nucleo/data/vacationPlans');
    const espera = {};
    vi.spyOn(datos, 'fetchVacationPlans').mockImplementation((year) => new Promise((r) => { espera[year] = () => r({ data: [{ id: year, year }], error: null }); }));
    const s = useStaffStore.getState();
    const uno = s.fetchVacationPlans(2026); await vi.waitFor(() => expect(espera[2026]).toBeTruthy());
    const dos = s.fetchVacationPlans(2027); await vi.waitFor(() => expect(espera[2027]).toBeTruthy());
    espera[2027](); await dos; espera[2026](); await uno;
    expect(useStaffStore.getState().vacationPlans.map((p) => p.year)).toEqual([2027]);
});
