import { describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'yo' }, hasPermission: () => true, getScope: () => 'ALL' }) }));
vi.mock('../../src/views/solicitudes/DetalleSolicitud', () => ({ default: () => null }));

const { ModalSolicitud } = await import('../../src/views/solicitudes/TarjetaSolicitud');

const abrir = (req, props = {}) => {
    cleanup();
    render(<MemoryRouter><ModalSolicitud canApprove employeesById={new Map()} onCerrar={() => {}} onDecidir={() => {}}
        accionPropia={req.employee_id === 'yo' ? { label: 'Cancelar solicitud', onClick: () => {} } : null} {...props}
        req={{ id: 's1', type: 'ABONO_CREDITO_CHANGE', status: 'PENDING', created_at: '2026-12-30T15:00:00Z', metadata: { que: 'ANULAR', monto_actual: 1 }, ...req }} /></MemoryRouter>);
    const hay = (name) => !!screen.queryByRole('button', { name });
    return { aprobar: hay('Aprobar'), rechazar: hay('Rechazar'), confirmarRechazo: hay('Confirmar rechazo'), cancelar: hay('Cancelar solicitud'), aviso: !!screen.queryByText(/La pediste tú/) };
};

describe('la corrección de un abono, en pantalla', () => {
    it('propia: aprobar o cancelar, con el aviso y sin rechazar', () => {
        const propia = { aprobar: true, rechazar: false, confirmarRechazo: false, cancelar: true, aviso: true };
        expect(abrir({ employee_id: 'yo' })).toEqual(propia);
        expect(abrir({ employee_id: 'yo' }, { accionInicial: 'reject' })).toEqual(propia);
    });
    it('propia sin poder decidirla: igual que siempre', () => {
        expect(abrir({ employee_id: 'yo' }, { canApprove: false })).toEqual({ aprobar: false, rechazar: false, confirmarRechazo: false, cancelar: true, aviso: false });
    });
    it('de otra persona, y otra solicitud propia: igual que siempre', () => {
        const comoSiempre = { aprobar: true, rechazar: true, confirmarRechazo: false, aviso: false };
        expect(abrir({ employee_id: 'otra' })).toEqual({ ...comoSiempre, cancelar: false });
        expect(abrir({ employee_id: 'yo', type: 'ANNULMENT_REQUEST', metadata: {} })).toEqual({ ...comoSiempre, cancelar: true });
    });
});
