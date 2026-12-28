// Aprobar un cambio de turno cambia los dos horarios en la base, o no aprueba.
// Antes el horario se escribía aparte: si fallaba, quedaba aprobado y nadie se
// enteraba.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const datos = vi.hoisted(() => ({
    aprobarCambioDeTurno: vi.fn(), verCambioDeTurno: vi.fn(), fetchTurnosDelCambio: vi.fn(),
    decidirCambioDeTurnoComoPar: vi.fn(), resolverApprovalRequest: vi.fn(), insertApprovalRequest: vi.fn(),
    fetchEmployeeRango: vi.fn(async () => ({ data: { rango: 2 }, error: null })),
    fetchEmployeeApprovalInfo: vi.fn(async () => ({ data: { branch_id: 4 }, error: null })),
    fetchEmployeeName: vi.fn(async () => ({ data: { name: 'Beto Ruiz' }, error: null })),
}));
const notifyEmployees = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@nucleo/data/requests', async (orig) => ({ ...(await orig()), ...datos }));
vi.mock('@nucleo/context/AuthContext', async (orig) => ({ ...(await orig()), useAuth: () => ({ user: { id: 'jefe' }, hasPermission: () => true }) }));
vi.mock('@nucleo/utils/notify', async (orig) => ({ ...(await orig()), notifyEmployees }));

import { createRequestsSlice } from '@nucleo/store/slices/requestsAcciones';
import { YA_AVISADO } from '@nucleo/store/slices/requestsSlice';
import { useToastStore } from '@nucleo/store/toastStore';
import { textoDelAlmuerzo, textoDelDia } from '@nucleo/utils/cambioDeTurno';
import { resolverTurnoDelDia } from '@nucleo/utils/turnoDelDia';
import { MemoryRouter } from 'react-router-dom';
import HorariosDelCambio from '../../src/views/solicitudes/HorariosDelCambio';
import { ModalSolicitud } from '../../src/views/solicitudes/TarjetaSolicitud';

const manana = { trabaja: true, inicio: '07:00', fin: '16:00', pausa_inicio: '12:00', pausa_minutos: 60 };
const libre = { trabaja: false };
const plan = { puede: true, personas: [
    { employee_id: 'a', antes: manana, despues: libre }, { employee_id: 'b', antes: libre, despues: manana }] };
const req = { id: 9, type: 'SHIFT_CHANGE', status: 'PENDING', current_level: 2, approver_id: 'jefe', employee_id: 'a',
    employee: { id: 'a', name: 'Ana Paz', branch_id: 4 }, metadata: { targetEmployeeId: 'b', targetEmployeeName: 'Beto Ruiz', date: '2027-01-05' } };

const armar = () => {
    let estado = { appendAuditLog: vi.fn(async () => {}), registerEmployeeEvent: vi.fn(), employees: [], shifts: [] };
    const set = (p) => { estado = { ...estado, ...(typeof p === 'function' ? p(estado) : p) }; };
    set(createRequestsSlice(set, () => estado));
    set({ requests: [req] });
    return () => estado;
};

describe('aprobar un cambio de turno', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it('aprueba con la función de la base, y avisa a cada quien cómo le queda', async () => {
        datos.aprobarCambioDeTurno.mockResolvedValue({ data: { ok: true, ...plan }, error: null });
        const get = armar();
        expect(await get().approveRequest(9, 'jefe', 'dale', req)).toBe(true);
        expect(datos.aprobarCambioDeTurno).toHaveBeenCalledWith(9, 2, 'dale');
        expect(datos.resolverApprovalRequest).not.toHaveBeenCalled();
        expect(get().registerEmployeeEvent).not.toHaveBeenCalled(); // el evento lo anota la base
        expect(get().requests[0].status).toBe('APPROVED');
        const avisos = JSON.stringify(notifyEmployees.mock.calls);
        expect(notifyEmployees).toHaveBeenCalledTimes(2);
        expect(avisos).toContain('"myShift":"Libre"');
        expect(avisos).toContain(`"myShift":"${textoDelDia(manana)}"`);
    });

    it('si la base no deja, sigue pendiente, dice por qué y no avisa a nadie', async () => {
        datos.aprobarCambioDeTurno.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'Beto tiene permiso ese día.' } });
        const get = armar();
        expect(await get().approveRequest(9, 'jefe', '', req)).toBe(YA_AVISADO);
        expect(get().requests[0].status).toBe('PENDING');
        expect(useToastStore.getState().message).toContain('Beto tiene permiso ese día.');
        expect(notifyEmployees).not.toHaveBeenCalled();
    });

    it('la otra persona, si es jefatura, lo cierra por la misma función', async () => {
        datos.aprobarCambioDeTurno.mockResolvedValue({ data: { ok: true, ...plan }, error: null });
        const uno = { ...req, current_level: 1, approver_id: 'b' };
        const get = armar();
        await get().approveRequest(9, 'b', '', uno);
        expect(datos.aprobarCambioDeTurno).toHaveBeenCalledWith(9, 1, '');
        expect(datos.decidirCambioDeTurnoComoPar).not.toHaveBeenCalled();
    });

    it('al pedirlo guarda los turnos de la semana elegida', async () => {
        datos.fetchTurnosDelCambio.mockResolvedValue({ data: { propio: manana, companero: null }, error: null });
        datos.insertApprovalRequest.mockResolvedValue({ data: { id: 1, employee_id: 'a', approver_id: 'b' }, error: null });
        await armar()().createRequest('a', 'SHIFT_CHANGE', { targetEmployeeId: 'b', date: '2027-01-05' }, 'x');
        expect(datos.fetchTurnosDelCambio).toHaveBeenCalledWith('a', 'b', '2027-01-05', []);
        expect(datos.insertApprovalRequest.mock.calls[0][0].metadata).toMatchObject({ myShift: textoDelDia(manana), targetShift: 'Sin horario publicado' });
    });
});

describe('cómo queda el día antes de aprobar', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it('lee igual las horas propias del horario y las de la base', () => {
        const dia = resolverTurnoDelDia({ shiftId: '', customStart: '07:00', customEnd: '16:00', hasLunch: true, lunchStart: '12:00', lunchMinutes: 60 }, []);
        expect([textoDelDia(dia), textoDelAlmuerzo(dia)]).toEqual([textoDelDia(manana), textoDelAlmuerzo(manana)]);
    });
    it('muestra el antes y el después de los dos', async () => {
        datos.verCambioDeTurno.mockResolvedValue({ data: plan, error: null });
        render(<HorariosDelCambio req={req} meta={req.metadata} />);
        expect(await screen.findByText('Queda: Libre')).toBeTruthy();
        expect(document.body.textContent).toContain(`Queda: ${textoDelDia(manana)}`);
    });
    it('avisa si falta aceptar y si alguien se queda sin descanso, sin frenar', async () => {
        datos.verCambioDeTurno.mockResolvedValue({ data: { ...plan, falta_aceptar: true, personas: [plan.personas[0], { ...plan.personas[1], sin_descanso: true }] }, error: null });
        render(<HorariosDelCambio req={req} meta={req.metadata} />);
        expect(await screen.findByText('Falta que Beto Ruiz acepte.')).toBeTruthy();
        expect(screen.getByText('Beto Ruiz se queda sin día de descanso esa semana.')).toBeTruthy();
        expect(screen.queryByText(/No se puede aprobar/)).toBeNull();
    });
    it('dice por qué no se puede', async () => {
        datos.verCambioDeTurno.mockResolvedValue({ data: { puede: false, motivo: 'Ana está de vacaciones ese día.' }, error: null });
        render(<HorariosDelCambio req={req} meta={req.metadata} />);
        expect(await screen.findByText(/Ana está de vacaciones ese día/)).toBeTruthy();
    });
    it.each([
        ['no se puede: apagado', { data: { puede: false, motivo: 'Ana está de vacaciones ese día.' }, error: null }, true, /No se puede aprobar/],
        ['no se pudo leer: encendido, decide la base', { data: null, error: { message: 'x' } }, false, /No se pudo ver/],
    ])('«Aprobar» si %s', async (_, vista, apagado, aviso) => {
        datos.verCambioDeTurno.mockResolvedValue(vista);
        render(<MemoryRouter><ModalSolicitud req={req} canApprove employeesById={new Map()} onCerrar={() => {}} onDecidir={() => {}} /></MemoryRouter>);
        await screen.findByText(aviso, {}, { timeout: 8000 });
        await waitFor(() => expect(screen.getByRole('button', { name: 'Aprobar' }).disabled).toBe(apagado));
        expect(screen.getByRole('button', { name: 'Rechazar' }).disabled).toBe(false);
    });
    it('si no se pudo leer lo dice, y se recupera al reintentar', async () => {
        datos.verCambioDeTurno.mockResolvedValueOnce({ data: null, error: { message: 'x' } }).mockResolvedValue({ data: plan, error: null });
        render(<HorariosDelCambio req={req} meta={req.metadata} />);
        fireEvent.click(await screen.findByText('Volver a intentar'));
        await waitFor(() => expect(screen.getByText('Queda: Libre')).toBeTruthy());
    });
    it('ya resuelta, no vuelve a preguntar', () => {
        render(<HorariosDelCambio req={{ ...req, status: 'APPROVED' }} meta={{ ...req.metadata, myShift: 'Libre' }} />);
        expect(datos.verCambioDeTurno).not.toHaveBeenCalled();
        expect(screen.getByText('Libre')).toBeTruthy();
    });
});
