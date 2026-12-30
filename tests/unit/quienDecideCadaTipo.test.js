// Quién puede decidir cada tipo de solicitud, con los permisos de los cargos de
// producción (la foto que ya usa gate:novedades). La tarjeta del aviso, el
// detalle de la app y la bandeja tienen que contestar lo mismo que la base.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { puedeDecidirAviso, seDecideEnLaTarjeta } from '@nucleo/utils/accionesDeAviso';
import { avisoDeLoPropio, puedeDecidirSolicitud, reglasDeBandeja } from '@nucleo/utils/bandejaDeSolicitudes';
import { esOperativa } from '@nucleo/store/slices/requestsSlice';

// Lo que cobra la base: `modulo_de_aprobacion()` y la policy de UPDATE.
const EN_LA_BASE = {
    ANNULMENT_REQUEST: 'requests_facturacion', PAYMENT_CHANGE_REQUEST: 'requests_facturacion',
    VENDOR_CHANGE_REQUEST: 'requests_facturacion', CLIENT_CHANGE_REQUEST: 'requests_facturacion',
    INVENTORY_LOAD_REQUEST: 'requests_inventario', INVENTORY_DISCARD_REQUEST: 'requests_inventario',
    MINMAX_CHANGE_REQUEST: 'requests_minmax',
    CAJA_MOVIMIENTO_CHANGE: 'requests_caja', CAJA_INGRESO_AUTORIZACION: 'requests_caja',
    ABONO_CREDITO_CHANGE: 'requests_cuentas_por_cobrar', ABONO_APROBACION: 'requests_cuentas_por_cobrar',
    DIST_DESCUENTO: 'requests_distribucion', DIST_INVALIDACION: 'requests_distribucion',
    VACATION: 'requests_personales', PERMIT: 'requests_personales', DISABILITY: 'requests_personales',
    SHIFT_CHANGE: 'requests_personales', ADVANCE: 'requests_personales',
    CERTIFICATE: 'requests_personales', OVERTIME: 'requests_personales',
};
const TIPOS = Object.entries(EN_LA_BASE);
const { cargos } = JSON.parse(readFileSync('scripts/db/permisos-de-cargos.json', 'utf8'));
const LETRA = { can_view: 'v', can_edit: 'e', can_approve: 'a' };
const de = (p) => ({
    hasPermission: (m, a) => (p[m] ?? '').includes(LETRA[a]),
    getScope: (m) => (p[m] ? 'ALL' : 'MINE'),
});
const solicitud = (type, extra = {}) => ({ id: 's', type, status: 'PENDING', employee_id: 'pide', approver_id: 'otra', metadata: {}, ...extra });
const aviso = (type) => (type === 'MINMAX_CHANGE_REQUEST'
    ? { type: 'MINMAX_PENDING', metadata: { request_type: 'MINMAX', request_id: 's' } }
    : { type: 'REQUEST_PENDING', metadata: { request_type: type, request_id: 's' } });

describe('quién decide cada tipo', () => {
    it.each(TIPOS)('%s: con sólo su permiso sale el botón; con todos los demás, no', (tipo, modulo) => {
        const suyo = de({ [modulo]: 'a' });
        const losDemas = de(Object.fromEntries(['requests', ...new Set(Object.values(EN_LA_BASE))]
            .filter((m) => m !== modulo).map((m) => [m, 'vea'])));
        expect(puedeDecidirAviso(aviso(tipo), suyo.hasPermission)).toBe(true);
        expect(puedeDecidirSolicitud(solicitud(tipo), { miId: 'yo', ...suyo })).toBe(true);
        expect(puedeDecidirAviso(aviso(tipo), losDemas.hasPermission)).toBe(false);
        expect(puedeDecidirSolicitud(solicitud(tipo), { miId: 'yo', ...losDemas })).toBe(false);
    });

    it('cada cargo de producción ve en la app los mismos botones que en el portal y que acepta la base', () => {
        let conBoton = 0;
        for (const { nombre, p } of Object.values(cargos)) {
            const ctx = de(p);
            for (const [tipo, modulo] of TIPOS) {
                const base = (p[modulo] ?? '').includes('a');
                const donde = `${nombre} · ${tipo}`;
                expect(puedeDecidirSolicitud(solicitud(tipo), { miId: 'yo', ...ctx }), donde).toBe(base);
                expect(puedeDecidirAviso(aviso(tipo), ctx.hasPermission), donde).toBe(base);
                const ambito = esOperativa(tipo) || tipo === 'MINMAX_CHANGE_REQUEST' ? 'requests' : 'requests_personales';
                if (ctx.hasPermission(ambito, 'can_view')) {
                    const portal = reglasDeBandeja({ miId: 'yo', soloMio: false, ...ctx, canApprove: ctx.hasPermission(ambito, 'can_approve') });
                    expect(portal.puedeDecidir(solicitud(tipo)), donde).toBe(base);
                }
                if (base) conBoton++;
            }
        }
        expect(conBoton).toBeGreaterThan(50);
    });

    it('lo propio no se decide donde la base exige a otra persona', () => {
        const todo = { hasPermission: () => true, getScope: () => 'ALL' };
        for (const [tipo, modulo] of TIPOS) {
            expect(puedeDecidirSolicitud(solicitud(tipo, { employee_id: 'yo' }), { miId: 'yo', ...todo }), tipo)
                .toBe(['requests_facturacion', 'requests_inventario', 'requests_minmax'].includes(modulo));
        }
    });

    it('con cargo de superusuario, lo propio cambia sólo en la corrección de un abono', () => {
        const todo = { miId: 'yo', hasPermission: () => true, getScope: () => 'ALL' };
        const cambian = TIPOS.map(([tipo]) => tipo).filter((tipo) => {
            const mia = solicitud(tipo, { employee_id: 'yo' });
            return puedeDecidirSolicitud(mia, { ...todo, isSU: true }) !== puedeDecidirSolicitud(mia, todo);
        });
        expect(cambian).toEqual(['ABONO_CREDITO_CHANGE']);

        const mia = solicitud('ABONO_CREDITO_CHANGE', { employee_id: 'yo' });
        const enPortal = (isSU) => reglasDeBandeja({ miId: 'yo', soloMio: false, canApprove: true, hasPermission: () => true, isSU }).puedeDecidir(mia);
        expect([enPortal(true), enPortal(false), enPortal(undefined), enPortal('true')]).toEqual([true, false, false, false]);
        // Avisa que es de uno mismo, y sólo en ésta.
        const avisan = TIPOS.map(([tipo]) => tipo).filter((tipo) => avisoDeLoPropio(solicitud(tipo, { employee_id: 'yo' }), 'yo'));
        expect(avisan).toEqual(['ABONO_CREDITO_CHANGE']);
        expect(avisoDeLoPropio(mia, 'yo')).toContain('La pediste tú');
        expect([avisoDeLoPropio(mia, 'otra'), avisoDeLoPropio(mia, null), avisoDeLoPropio(null, 'yo')]).toEqual(['', '', '']);
        // Sin el permiso de aprobar, o con «sólo míos», tampoco.
        expect(puedeDecidirSolicitud(mia, { ...todo, isSU: true, hasPermission: () => false })).toBe(false);
        expect(puedeDecidirSolicitud(mia, { ...todo, isSU: true, getScope: () => 'MINE' })).toBe(false);
        expect(puedeDecidirSolicitud({ ...mia, status: 'APPROVED' }, { ...todo, isSU: true })).toBe(false);
    });

    it('el alcance: «sólo míos» no decide, «mi sucursal» sólo la suya', () => {
        const con = (alcance, sala) => ({ miId: 'yo', miSala: 3, hasPermission: () => true, getScope: () => alcance, req: solicitud('VACATION', { employee: { branch_id: sala } }) });
        const pregunta = ({ req, ...ctx }) => puedeDecidirSolicitud(req, ctx);
        expect(pregunta(con('MINE', 3))).toBe(false);
        expect(pregunta(con('BRANCH', 3))).toBe(true);
        expect(pregunta(con('BRANCH', 4))).toBe(false);
        expect(pregunta(con('ALL', 4))).toBe(true);
    });

    it('la otra persona del cambio de turno acepta sin tener permiso', () => {
        const nada = { hasPermission: () => false, getScope: () => 'MINE' };
        const r = solicitud('SHIFT_CHANGE', { approver_id: 'beto' });
        expect(puedeDecidirSolicitud(r, { miId: 'beto', ...nada })).toBe(true);
        expect(puedeDecidirSolicitud(r, { miId: 'nadie', ...nada })).toBe(false);
        expect(puedeDecidirSolicitud({ ...r, status: 'APPROVED' }, { miId: 'beto', ...nada })).toBe(false);
    });

    it('el cambio de turno se decide viéndolo, no desde la tarjeta del aviso', () => {
        expect(seDecideEnLaTarjeta(aviso('SHIFT_CHANGE'), () => true)).toBe(false);
        expect(seDecideEnLaTarjeta(aviso('VACATION'), () => true)).toBe(true);
    });

    it('un aviso sin tipo no ofrece decidir', () => {
        expect(puedeDecidirAviso({ type: 'REQUEST_PENDING', metadata: { request_id: 's' } }, () => true)).toBe(false);
    });
});
