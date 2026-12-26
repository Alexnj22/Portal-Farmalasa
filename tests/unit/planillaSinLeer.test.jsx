// Una planilla que no se pudo leer avisa y no ofrece generar, imprimir ni aprobar.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const CAIDA = { message: 'canceling statement due to statement timeout', code: '57014' };
let respuesta;
const consulta = (tabla) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then' ? (ok) => Promise.resolve(respuesta(tabla)).then(ok) : q), apply: () => q });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: (t) => consulta(t), rpc: (t) => consulta(t), channel: () => consulta(''), removeChannel: () => {} } }));
const sesion = { user: { id: 'e1' }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { useStaffStore } = await import('@nucleo/store/staffStore');
const { default: PayrollView } = await import('../../src/views/PayrollView');
const { default: FormEditPayrollEntry } = await import('../../src/components/forms/FormEditPayrollEntry');

const periodo = (id, name) => ({ id, name, status: 'DRAFT', start_date: '2026-12-01', end_date: '2026-12-15' });
const bien = (t) => ({
    data: t === 'payroll_periods' ? [periodo('p1', 'Quincena uno'), periodo('p2', 'Quincena dos')] : t === 'payroll_entries' ? [{ id: 'f1', period_id: 'p1', employee_id: 'e1', net_pay: 200, status: 'PENDING' }] : [],
    error: null, count: 0,
});
const cae = (tabla) => (t) => (t === tabla ? { data: null, error: CAIDA, count: null } : bien(t));
const inicial = useStaffStore.getState();
beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    respuesta = bien;
    useStaffStore.setState({ ...inicial, branches: [{ id: 1, name: 'Salud 1' }], employees: [{ id: 'e1', name: 'ANA LOPEZ', branchId: 1 }] }, true);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const abrir = () => render(<MemoryRouter><PayrollView openModal={() => {}} /></MemoryRouter>);

describe('planilla que no se pudo leer', () => {
    it('sin los períodos no dice que no hay, y vuelve a intentar', async () => {
        respuesta = cae('payroll_periods');
        abrir();
        expect(await screen.findByText('No se pudo cargar la planilla')).toBeTruthy();
        expect(screen.queryByText('Sin períodos')).toBeNull();
        respuesta = bien;
        fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
        expect(await screen.findByText('Quincena uno')).toBeTruthy();
    });
    it('al cambiar de quincena y fallar no deja las filas de la anterior', async () => {
        abrir();
        fireEvent.click(await screen.findByText('Quincena uno'));
        expect(await screen.findByRole('button', { name: 'CSV Banco' })).toBeTruthy();
        respuesta = cae('payroll_entries');
        fireEvent.click(screen.getByText('Quincena dos'));
        expect(await screen.findByText('No se pudo cargar esta planilla')).toBeTruthy();
        for (const name of ['CSV Banco', 'Regenerar', 'Generar Planilla', 'Aprobar']) expect(screen.queryByRole('button', { name })).toBeNull();
        expect(useStaffStore.getState().payrollEntries).toEqual([]);
    });
    it('mientras carga otra quincena, tampoco quedan las filas de la anterior', async () => {
        await useStaffStore.getState().fetchPayrollEntries('p1');
        expect(useStaffStore.getState().payrollEntries).toHaveLength(1);
        let soltar;
        respuesta = () => new Promise((r) => { soltar = r; });
        const lectura = useStaffStore.getState().fetchPayrollEntries('p2');
        await vi.waitFor(() => expect(soltar).toBeTypeOf('function'));
        expect(useStaffStore.getState().payrollEntries).toEqual([]);
        soltar({ data: [], error: null });
        await lectura;
    });
    it('dice que no pudo revisar las horas sin aprobar', async () => {
        respuesta = cae('timesheets');
        abrir();
        fireEvent.click(await screen.findByText('Quincena uno'));
        expect(await screen.findByText(/No se pudo revisar si quedan horas sin aprobar/)).toBeTruthy();
    });
    it('el banco de horas avisa al editar un pago', async () => {
        respuesta = cae('overtime_bank');
        render(<FormEditPayrollEntry formData={{ _entry: { id: 'f1', employee_id: 'e1', employee: { id: 'e1', base_salary: 400 } } }} setFormData={() => {}} />);
        expect(await screen.findByText('No se pudo leer su banco de horas extra.')).toBeTruthy();
    });
});
