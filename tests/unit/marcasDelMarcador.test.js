// El marcador decide si toca entrada o salida con sus marcas. El aviso de
// «sesión cerrada» llega a todas las pestañas: si se las borra, quien va
// saliendo queda con otra entrada.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoy = { id: 1, employee_id: 7, timestamp: new Date(Date.now() - 3600_000).toISOString(), type: 'IN' };
const marcajes = vi.fn(async () => ({ marcajes: [hoy] }));
const vacia = { data: [], error: null };
const consulta = new Proxy(function () {}, { get: (_, k) => (k === 'then' ? (ok) => ok(vacia) : () => consulta) });
vi.mock('@nucleo/supabaseClient', () => ({ supabase: {
    from: () => consulta, channel: () => consulta, removeChannel: () => {}, auth: {},
    rpc: async (n) => (n === 'get_kiosk_boot_payload'
        ? { data: { employees: [{ id: 7, name: 'Ana' }], shifts: [], announcements: [], branches: [] }, error: null } : vacia),
} }));
vi.mock('@nucleo/data/kiosco', async (orig) => ({ ...(await orig()), kioscoMarcajesRecientes: marcajes }));
const leer = vi.fn(async () => ({ data: [hoy], error: null }));
vi.mock('@nucleo/data/employees', async (orig) => ({ ...(await orig()), fetchAttendanceSince: leer }));

const { useStaffStore } = await import('@nucleo/store/staffStore');
const s = () => useStaffStore.getState();
const deAna = () => s().employees.find((e) => e.id === 7)?.attendance?.map((m) => m.id) || [];

describe('las marcas del marcador cuando alguien cierra sesión', () => {
    beforeEach(() => {
        localStorage.setItem('kiosk_config', JSON.stringify({ deviceId: 'd', deviceToken: 't' }));
        useStaffStore.setState({ employees: [], marcasDelMarcador: false, attendanceLoaded: false });
    });

    it('se quedan si otra pestaña cierra sesión', async () => {
        expect(await s().fetchKioskBoot()).toBe(true);
        expect(deAna()).toEqual([1]);
        s().resetBootState();
        expect(deAna()).toEqual([1]);
    });

    it('se quedan si el aviso llega tarde, con el marcador ya abierto o a medio abrir', async () => {
        useStaffStore.setState({ employees: [{ id: 7, attendance: [] }] });
        await s().loadAttendanceLastDays(14);
        s().resetBootState();                       // alguien sale
        expect(deAna()).toEqual([]);
        let soltar;
        marcajes.mockImplementationOnce(() => new Promise((ok) => { soltar = () => ok({ marcajes: [hoy] }); }));
        const abre = s().fetchKioskBoot();          // y se abre el marcador
        await vi.waitFor(() => expect(soltar).toBeTruthy());
        s().resetBootState();                       // el aviso, a medio abrir
        soltar(); await abre;
        s().resetBootState();                       // y otro, ya abierto
        expect(deAna()).toEqual([1]);
    });

    it('si después entra una persona, al salir sí se limpian', async () => {
        await s().fetchKioskBoot();
        s().fetchBoot().catch(() => {});
        await s().loadAttendanceLastDays(14, { releer: true });
        s().resetBootState();
        expect(deAna()).toEqual([]);
    });
});
