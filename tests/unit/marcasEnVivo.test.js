// El Monitor dice «En vivo»: las marcas se tienen que volver a leer. Antes, con
// la copia ya cargada, la lectura se saltaba y quedaban las de cuando se entró.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

let filas = [];
let error = null;
const leer = vi.fn(async () => (error ? { data: null, error } : { data: filas, error: null }));
const leerNuevas = vi.fn(async (id) => (error ? { data: null, error } : { data: filas.filter((f) => f.id > id), error: null }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: () => ({}), channel: () => ({}), auth: {} } }));
vi.mock('@nucleo/utils/errorMessages', async (orig) => ({ ...(await orig()), mensajeAmigable: vi.fn(() => 'x') }));
vi.mock('@nucleo/data/employees', async (orig) => ({ ...(await orig()), fetchAttendanceSince: leer, fetchMarcasDespuesDe: leerNuevas }));

const { useStaffStore } = await import('@nucleo/store/staffStore');
const { reiniciarMarcasEnVivo, useMarcasEnVivo } = await import('@nucleo/hooks/useMarcasEnVivo');
const { mensajeAmigable } = await import('@nucleo/utils/errorMessages');
const { presentesEl } = await import('@nucleo/utils/inicio');
const { createEmployeeSlice } = await import('@nucleo/store/slices/employeeSlice');

const hace = (horas) => new Date(Date.now() - horas * 3600_000).toISOString();
const marca = (id, employee_id, horas, type = 'IN') => ({ id, employee_id, timestamp: hace(horas), type });
function tienda(employees) {
    let state = {};
    const set = (p) => { state = { ...state, ...(typeof p === 'function' ? p(state) : p) }; };
    state = { ...createEmployeeSlice(set, () => state), employees };
    return () => state;
}
const ids = (get, i = 0) => get().employees[i].attendance.map((a) => a.id);

describe('releer las marcas', () => {
    let get;
    beforeEach(async () => {
        error = null;
        filas = [marca(1, 7, 24 * 9), marca(2, 7, 3), marca(3, 9, 3)];
        get = tienda([{ id: 7, attendance: [] }, { id: 9, attendance: [] }]);
        await get().loadAttendanceLastDays(15);
        leer.mockClear();
    });

    it('trae la marca nueva y conserva lo anterior a la ventana', async () => {
        filas = [filas[1], filas[2], marca(4, 7, 0.1, 'OUT')];
        expect(await get().loadAttendanceLastDays(2, { releer: true })).toBe(true);
        expect(ids(get)).toEqual([1, 2, 4]);
        expect(get().attendanceDias).toBe(15);
    });

    it('una marca borrada dentro de la ventana desaparece', async () => {
        filas = [filas[2]];
        await get().loadAttendanceLastDays(2, { releer: true });
        expect(ids(get)).toEqual([1]);
    });

    it('sin cambios, cada ficha sigue siendo la misma', async () => {
        const antes = get().employees;
        filas = [filas[1], filas[2]];
        await get().loadAttendanceLastDays(2, { releer: true });
        expect(leer).toHaveBeenCalledTimes(1);
        expect(get().employees[0]).toBe(antes[0]);
        expect(get().employees[1]).toBe(antes[1]);
    });

    it('si falla lo dice y no borra lo que había', async () => {
        error = new Error('sin red');
        expect(await get().loadAttendanceLastDays(2, { releer: true })).toBe(false);
        expect(ids(get)).toEqual([1, 2]);
    });

    it('sin pedir relectura, la copia cargada alcanza', async () => {
        await get().loadAttendanceLastDays(2);
        expect(leer).not.toHaveBeenCalled();
    });
});

it('una marca de las 7 p. m. cuenta como de hoy, no de mañana', () => {
    const e = [{ id: 7, attendance: [{ id: 1, timestamp: '2026-12-28T01:00:00+00:00' }] }];
    expect(presentesEl(e, '2026-12-27')).toBe(1);
    expect(presentesEl(e, '2026-12-28')).toBe(0);
});

describe('sólo las nuevas', () => {
    it('pide desde la última leída y no desde la que uno mismo agregó', async () => {
        error = null;
        filas = [marca(100, 7, 5)];
        const get = tienda([{ id: 7, attendance: [] }, { id: 9, attendance: [] }]);
        await get().loadAttendanceLastDays(2);
        get().mergeKioskAttendance([marca(103, 7, 0.1)]); // propia, sin haber leído la 102
        filas = [filas[0], marca(102, 9, 0.2), marca(103, 7, 0.1)];
        leerNuevas.mockClear();
        expect(await get().leerMarcasNuevas()).toBe(true);
        expect(leerNuevas.mock.calls[0][0]).toBe(100);
        expect(ids(get)).toEqual([100, 103]);
        expect(ids(get, 1)).toEqual([102]);
    });
});

// Lo que pasa en memoria mientras una lectura completa viene en camino es más
// nuevo que la respuesta.
describe('una lectura vieja que termina después', () => {
    let get, soltar;
    beforeEach(async () => {
        error = null;
        filas = [marca(300, 7, 5), marca(301, 7, 4)];
        get = tienda([{ id: 7, attendance: [] }]);
        await get().loadAttendanceLastDays(2);
        const viejas = filas;
        leer.mockImplementationOnce(() => new Promise((ok) => { soltar = () => ok({ data: viejas, error: null }); }));
    });
    const completa = () => get().loadAttendanceLastDays(2, { releer: true });

    it('no borra la marca nueva que llegó entretanto', async () => {
        const p = completa();
        filas = [...filas, marca(302, 7, 0.1)];
        await get().leerMarcasNuevas();
        soltar(); await p;
        expect(ids(get)).toEqual([300, 301, 302]);
    });

    it('respeta la agregada, la corregida y la quitada a mano', async () => {
        const p = completa();
        const [, segunda] = get().employees[0].attendance;
        get().setEmployees((l) => l.map((e) => ({ ...e, attendance: [{ ...segunda, type: 'OUT' }, marca(305, 7, 0.1)] })));
        soltar(); await p;
        expect(ids(get)).toEqual([301, 305]);
        expect(get().employees[0].attendance[0].type).toBe('OUT');
    });
});

describe('useMarcasEnVivo', () => {
    const min = 60_000;
    // De a 5 s: dentro de un `act` no se redibuja, y la espera sale del estado.
    const pasar = async (ms) => { for (let t = 0; t <= ms; t += 5000) await act(async () => { await vi.advanceTimersByTimeAsync(ms ? 5000 : 0); }); };
    const contar = () => [leer.mock.calls.length, leerNuevas.mock.calls.length];
    let ver = 'visible';
    beforeEach(() => {
        vi.useFakeTimers();
        reiniciarMarcasEnVivo();
        error = null; ver = 'visible';
        filas = [marca(200, 7, 3)];
        vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => ver);
        useStaffStore.setState({ employees: [{ id: 7, attendance: [] }], attendanceLoaded: false, attendanceDias: 0 });
        leer.mockClear(); leerNuevas.mockClear(); mensajeAmigable.mockClear();
    });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    it('una completa al entrar, luego sólo lo nuevo, y otra completa a los 5 minutos', async () => {
        const h = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        expect(contar()).toEqual([1, 0]);
        expect(h.result.current.alDia).toBeInstanceOf(Date);
        await pasar(4 * min);
        expect(contar()[0]).toBe(1);
        expect(contar()[1]).toBeGreaterThanOrEqual(6);
        await pasar(2 * min);
        expect(contar()[0]).toBe(2);
        h.unmount();
    });

    it('dos toques seguidos a refrescar son una sola lectura, y ninguna se cruza', async () => {
        const h = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        let vivas = 0, tope = 0;
        const lenta = (r) => async () => { vivas++; tope = Math.max(tope, vivas); await new Promise((ok) => setTimeout(ok, 20_000)); vivas--; return r(); };
        leerNuevas.mockImplementationOnce(lenta(() => ({ data: [], error: null })));
        await pasar(30_000); // una vuelta de nuevas queda en camino
        leer.mockImplementation(lenta(() => ({ data: filas, error: null })));
        leer.mockClear();
        await act(async () => { h.result.current.refrescar(); h.result.current.refrescar(); });
        await pasar(2 * min);
        expect(leer).toHaveBeenCalledTimes(1);
        expect(tope).toBe(1);
        leer.mockImplementation(async () => (error ? { data: null, error } : { data: filas, error: null }));
        h.unmount();
    });

    it('con dos pantallas abiertas hay una sola lectura', async () => {
        const a = renderHook(() => useMarcasEnVivo());
        const b = renderHook(() => useMarcasEnVivo());
        await pasar(4 * min);
        expect(contar()[0]).toBe(1);
        expect(contar()[1]).toBeLessThanOrEqual(8);
        expect(b.result.current.alDia).toBe(a.result.current.alDia);
        a.unmount(); b.unmount();
    });

    it('quien necesita más días los pide, y las demás siguen con lo mismo', async () => {
        const a = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        const b = renderHook(() => useMarcasEnVivo({ dias: 62 }));
        await pasar(0);
        expect(leer).toHaveBeenCalledTimes(2);
        expect(Date.now() - +new Date(leer.mock.calls[1][0])).toBeGreaterThan(61 * 24 * 60 * min);
        a.unmount(); b.unmount();
    });

    it('abierto desde hace tres días: al volver relee todo el hueco y recién ahí cambia el día', async () => {
        const h = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        const dia = h.result.current.dia;
        ver = 'hidden';
        vi.setSystemTime(Date.now() + 3 * 24 * 60 * min);
        await pasar(5000);
        expect(h.result.current.dia).toBe(dia);
        ver = 'visible';
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(leer).toHaveBeenCalledTimes(2);
        expect(Date.now() - +new Date(leer.mock.calls[1][0])).toBeGreaterThanOrEqual(4 * 24 * 60 * min);
        expect(h.result.current.dia).not.toBe(dia);
        h.unmount();
    });

    it('un corte corto no invalida lo leído; uno largo, sí', async () => {
        const h = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        error = new Error('sin red');
        await pasar(min);
        expect(h.result.current).toMatchObject({ sinLeer: true, vencida: false });
        await pasar(16 * min);
        expect(h.result.current.vencida).toBe(true);
        h.unmount();
    });

    it('oculta no pide nada, y al volver se pone al día', async () => {
        const h = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        ver = 'hidden';
        await pasar(4 * min);
        expect(contar()).toEqual([1, 0]);
        ver = 'visible';
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(contar()).toEqual([1, 1]);
        h.unmount();
    });

    it('una falla suelta que se recupera al reintentar no se avisa', async () => {
        const h = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        error = new Error('sin red');
        await pasar(30_000);
        error = null;
        await pasar(10 * min);
        expect(h.result.current.sinLeer).toBe(false);
        expect(mensajeAmigable).not.toHaveBeenCalled();
        h.unmount();
    });

    it('si falla lo dice, espera cada vez más y avisa a Soporte una vez', async () => {
        const h = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        error = new Error('sin red');
        await pasar(10 * min);
        expect(h.result.current.sinLeer).toBe(true);
        expect(contar()[0] + contar()[1]).toBeLessThanOrEqual(6); // sin espera serían 20
        expect(mensajeAmigable).toHaveBeenCalledTimes(1);
        error = null;
        await act(async () => { await h.result.current.refrescar(); });
        expect(h.result.current.sinLeer).toBe(false);
        h.unmount();
    });

    it('una lectura que nunca contesta cuenta como falla: avisa, vence y se recupera sola', async () => {
        const h = renderHook(() => useMarcasEnVivo());
        await pasar(0);
        const colgada = () => new Promise(() => {});
        leerNuevas.mockImplementation(colgada); leer.mockImplementation(colgada);
        await pasar(2 * min);
        expect(h.result.current).toMatchObject({ sinLeer: true, vencida: false });
        await pasar(9 * min);
        expect(h.result.current.vencida).toBe(true);
        leer.mockImplementation(async () => ({ data: filas, error: null }));
        leerNuevas.mockImplementation(async () => ({ data: [], error: null }));
        await pasar(6 * min);
        expect(h.result.current).toMatchObject({ sinLeer: false, vencida: false });
        h.unmount();
    });

    it('a la persona siguiente no le quedan las marcas de la anterior', async () => {
        const a = renderHook(() => useMarcasEnVivo({ dias: 14 }));
        await pasar(0);
        let soltar;
        leer.mockImplementationOnce(() => new Promise((ok) => { soltar = () => ok({ data: [marca(201, 7, 1)], error: null }); }));
        act(() => { a.result.current.refrescar(); });
        await pasar(0);
        a.unmount();
        useStaffStore.getState().resetBootState(); // sale
        await act(async () => { soltar(); });
        const s = useStaffStore.getState();
        expect(s).toMatchObject({ attendanceLoaded: false, attendanceDias: 0, marcasCargadas: {} });
        expect(s.employees[0].attendance).toEqual([]);

        leer.mockClear();
        filas = [marca(200, 7, 3), marca(199, 7, 24 * 10)];
        const b = renderHook(() => useMarcasEnVivo({ dias: 14 }));
        expect(b.result.current).toMatchObject({ alDia: null, sinLeer: false });
        await pasar(0);
        expect(leer).toHaveBeenCalledTimes(1);
        expect(Date.now() - +new Date(leer.mock.calls[0][0])).toBeGreaterThanOrEqual(14 * 24 * 60 * min);
        expect(useStaffStore.getState().employees[0].attendance.map((m) => m.id)).toEqual([199, 200]);
        b.unmount();
    });
});
