// Auditoría de tiempos dice qué no se pudo leer. Antes una quincena sin leer se
// veía igual que una sin días, y un día se juzgaba con el horario de otra semana.
import React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getCurrentQuincenaStart, getQuincenaEnd, prevQuincena } from '@nucleo/utils/quincena';

const falla = new Set();
const respuestas = {};
let retiene = null; // retiene `pendientes_de_quincena`
const consulta = (nombre) => {
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(nombre === 'pendientes_de_quincena' ? retiene : null).then(() => (falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: respuestas[nombre] ?? [], error: null, count: 0 })).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, auth: { getSession: async () => ({ data: { session: null } }) },
    functions: { invoke: async () => ({ data: null, error: null }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA' }, hasPermission: () => true, getScope: () => 'ALL' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));

const { default: AttendanceAuditView } = await import('../../src/views/AttendanceAuditView');
const { useStaffStore } = await import('@nucleo/store/staffStore');

const PASADA = prevQuincena(getCurrentQuincenaStart());
beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    falla.clear(); retiene = null;
    Object.assign(respuestas, {
        timesheets: [{ id: 't1', employee_id: 'e1', work_date: getQuincenaEnd(PASADA), regular_hours: 8, status: 'PENDING' }],
        pendientes_de_quincena: { total: 0 },
        asistencia_por_resolver: { marcas: [], correcciones: [] },
    });
    useStaffStore.setState({ branches: [{ id: 1, name: 'Salud 1' }], shifts: [], employees: [{ id: 'e1', name: 'ANA LOPEZ', code: '1', branchId: 1, branch_id: 1, status: 'ACTIVO', attendance: [] }], loadAttendanceLastDays: async () => {} });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const abrir = async () => { await act(async () => { render(<MemoryRouter><AttendanceAuditView openModal={() => {}} /></MemoryRouter>); }); };
const anterior = async () => {
    if (!screen.queryAllByLabelText('Quincena anterior').length) await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /filtro/i })[0]); });
    await act(async () => { fireEvent.click(screen.getAllByLabelText('Quincena anterior')[0]); });
};

it.each([['timesheets', 'las horas'], ['employee_rosters', 'los horarios'], ['approval_requests', 'los turnos extra']])('sin leer %s lo dice, y al volver a intentar se quita', async (que, nombre) => {
    falla.add(que);
    await abrir();
    await screen.findByText(new RegExp(`No se pudo leer: ${nombre}\\. Lo que ves aquí puede estar incompleto`));
    if (que === 'timesheets') {
        expect(screen.queryByText('0.0h')).toBeNull(); // sin leer no es cero
        expect(screen.queryByText(/^Ana Lopez$/i)).toBeNull(); // ni una falta
        expect(await screen.findByText('No se pudo leer lo que falta decidir.')).toBeTruthy();
    }
    falla.clear();
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Volver a intentar' })[0]); });
    expect(await screen.findByText(/^Ana Lopez$/i)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/puede estar incompleto|falta decidir\./)).toBeNull());
});

it('sin leer las marcaciones lo dice, no muestra faltas y al volver a intentar se quita', async () => {
    let ok = false;
    useStaffStore.setState({ loadAttendanceLastDays: async () => ok });
    await abrir();
    await screen.findByText(/No se pudo leer: las marcaciones\./);
    expect(screen.queryByText(/^Ana Lopez$/i)).toBeNull();
    ok = true;
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Volver a intentar' })[0]); });
    expect(await screen.findByText(/^Ana Lopez$/i)).toBeTruthy();
});

it('lo pendiente de una quincena no se dice bajo otra', async () => {
    respuestas.pendientes_de_quincena = { total: 39, incompletas: 39 };
    await abrir(); await anterior();
    await screen.findByText(/No puedes cerrar la quincena/);
    respuestas.timesheets = [{ ...respuestas.timesheets[0], id: 't0', work_date: getQuincenaEnd(prevQuincena(PASADA)) }];
    retiene = new Promise(() => {});
    await anterior();
    await waitFor(() => expect(screen.queryByText(/No puedes cerrar la quincena/)).toBeNull());
});

it('la app avisa lo mismo, y limpia lo pendiente al cambiar de quincena', () => {
    const q = readFileSync('apps/mobile/componentes/personas/Quincena.js', 'utf8');
    expect(q).toContain('avisoAsistenciaSinLeer(sinLeer)');
    expect(q).toMatch(/setPendientesQ\(null\); setPorResolver\(\{ marcas: \[\], correcciones: \[\] \}\); \}, \[inicio\]\)/);
    expect(readFileSync('apps/mobile/app/auditoria-de-tiempos.js', 'utf8')).toContain('avisoAsistenciaSinLeer(sinLeer)');
});
