import { describe, it, expect, vi } from 'vitest';
import { notifyEmployees } from '@nucleo/utils/notify';
import { notifyEmployee } from '@nucleo/store/slices/requestsSlice';
import { misSolicitudes, pestanasDeDocumentos } from '@nucleo/utils/misDocumentos';
import { TIPOS_PARA_UNO_MISMO, TIPOS_PERSONALES } from '@nucleo/utils/solicitudPersonal';
import { recordatorioDeAnticipo, rotulosDeDecision } from '@nucleo/utils/decisionDeSolicitud';
import { puedeDecidirSolicitud } from '@nucleo/utils/bandejaDeSolicitudes';

vi.mock('@nucleo/utils/notify', () => ({ notifyEmployees: vi.fn() }));

const YO = 'yo'; const OTRA = 'otra';
const s = (id, x) => ({ id, type: 'PERMIT', status: 'PENDING', employee_id: YO, approver_id: 'jefe', current_level: 1, created_at: '2026-12-27T10:00:00Z', ...x });
const ids = (l) => l.map((r) => r.id).sort();

describe('mis solicitudes', () => {
    const filas = [
        s('mia'),
        s('mia-cerrada', { status: 'APPROVED' }),
        s('mi-cambio', { type: 'SHIFT_CHANGE', approver_id: OTRA }),
        s('me-toca', { type: 'SHIFT_CHANGE', employee_id: OTRA, approver_id: YO }),
        s('ya-contestada', { type: 'SHIFT_CHANGE', employee_id: OTRA, approver_id: YO, current_level: 2 }),
        s('cerrada-de-otra', { type: 'SHIFT_CHANGE', employee_id: OTRA, approver_id: YO, status: 'REJECTED' }),
        s('ajena', { employee_id: OTRA, approver_id: YO }),
        s('ajena-sin-mi', { type: 'DISABILITY', employee_id: OTRA }),
        s('de-la-sala', { type: 'ANNULMENT_REQUEST' }),
    ];
    it('trae sólo lo propio y los cambios de turno que esperan mi respuesta', () => {
        const r = misSolicitudes(filas, YO);
        expect(ids(r.mias)).toEqual(['mi-cambio', 'mia', 'mia-cerrada']);
        expect(ids(r.porContestar)).toEqual(['me-toca']);
    });
    it('lo último que pedí sale arriba, esté como esté', () => {
        const r = misSolicitudes([
            s('vieja-pendiente', { created_at: '2026-12-20T10:00:00Z' }),
            s('cancelada', { status: 'CANCELLED', created_at: '2026-12-27T10:00:00Z' }),
            s('recien-pedida', { created_at: '2026-12-28T17:00:00Z' }),
            s('rechazada', { status: 'REJECTED', created_at: '2026-12-26T10:00:00Z' }),
        ], YO);
        expect(r.mias.map((x) => x.id)).toEqual(['recien-pedida', 'cancelada', 'rechazada', 'vieja-pendiente']);
    });
    it('sin saber quién mira no muestra nada', () => {
        expect(misSolicitudes(filas, null)).toEqual({ porContestar: [], mias: [] });
        expect(misSolicitudes(null, YO)).toEqual({ porContestar: [], mias: [] });
    });
    it('«Mis solicitudes» sale siempre, aunque no haya ninguna', () => {
        expect(pestanasDeDocumentos([]).map((t) => t.key)).toEqual(['ALL', 'SOLICITUDES']);
    });
    it('cada quien pide seis tipos; las horas extra no', () => {
        expect(TIPOS_PARA_UNO_MISMO).toHaveLength(TIPOS_PERSONALES.length - 1);
        expect(TIPOS_PARA_UNO_MISMO).not.toContain('OVERTIME');
    });
    it('sin permiso de Solicitudes: la otra persona contesta, y nadie decide lo suyo', () => {
        const nadie = { miId: YO, hasPermission: () => false, getScope: () => 'MINE' };
        expect(puedeDecidirSolicitud(filas[3], nadie)).toBe(true);
        for (const t of TIPOS_PERSONALES) expect(puedeDecidirSolicitud(s('x', { type: t }), nadie), t).toBe(false);
    });
    it('la otra persona acepta; quien da la aprobación final aprueba', () => {
        expect(rotulosDeDecision(filas[3], false, YO).aprobar).toBe('Aceptar');
        expect(rotulosDeDecision(filas[3], false, 'jefe').aprobar).toBe('Aprobar');
        expect(rotulosDeDecision(filas[4], false, YO).aprobar).toBe('Aprobar');
    });
    it('a quien aprueba un anticipo se le recuerda la planilla; a quien lo pide, no', () => {
        const a = s('a', { type: 'ADVANCE' });
        expect(recordatorioDeAnticipo(a, 'jefe')).toMatch(/anótalo en la planilla/);
        expect(recordatorioDeAnticipo({ ...a, status: 'APPROVED' }, 'jefe')).toMatch(/Anótalo en la planilla/);
        expect(recordatorioDeAnticipo({ ...a, status: 'REJECTED' }, 'jefe')).toBeNull();
        expect(recordatorioDeAnticipo(a, YO)).toBeNull();
        expect(recordatorioDeAnticipo(s('b'), 'jefe')).toBeNull();
        expect(recordatorioDeAnticipo({ ...a, le_toca: { a_mi: false } }, 'admin')).toBeNull();
        expect(recordatorioDeAnticipo({ ...a, status: 'APPROVED', approver_id: 'jefe' }, 'admin')).toBeNull();
    });
    it('el aviso del cambio de turno nombra a la otra persona y abre esa solicitud', async () => {
        const meta = { targetEmployeeName: 'Beto José Muestra Ruiz' };
        await notifyEmployee(YO, 'jefe', 'SHIFT_CHANGE', 'APPROVED', '', meta, null, 'sol-1');
        await notifyEmployee(YO, 'jefe', 'SHIFT_CHANGE', 'REJECTED', 'No se puede', meta, null, 'sol-1');
        await notifyEmployee(YO, 'jefe', 'ANNULMENT_REQUEST', 'APPROVED', '', {}, null, 'sol-2');
        const [si, no, sala] = notifyEmployees.mock.calls.map((c) => c[1]);
        expect(si.body).toBe('Tu cambio de turno con Beto Muestra fue aprobado.');
        expect(no.body).toBe('Tu cambio de turno con Beto Muestra fue rechazado. Motivo: "No se puede"');
        expect(si.link).toBe('/solicitudes-personales?solicitud=sol-1');
        expect(sala.link).toBe('/solicitudes');
    });
});
