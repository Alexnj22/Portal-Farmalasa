// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { anular } = vi.hoisted(() => ({ anular: vi.fn() }));
vi.mock('@nucleo/data/inventarioInicial', () => ({ anularEnInventarioInicial: anular }));
let n = 0;
vi.mock('@nucleo/data/inventarioInicialCola', () => ({ nuevaClaveDeLinea: () => `k${++n}` }));
const { useLotesDeLaHoja } = await import('@nucleo/hooks/useLotesDeLaHoja');

const presentaciones = [{ value: '1', label: 'CAJA', factor: 10 }, { value: '2', label: 'UNIDAD', factor: 1 }];
const guardada = { id: 9, quien: 'yo', cantidad: 2, presentacion: 'CAJA', factor: 10, lote: 'A1', vence: '2028-08-31', vineta: null };
const bien = async (lineas) => ({ guardadas: lineas, rechazadas: [], sinSenal: false, avisos: [] });
const montar = (mas = {}) => {
    const mandar = vi.fn(mas.mandar ?? bien); const alGuardar = vi.fn(); const alSalir = vi.fn();
    const r = renderHook(() => useLotesDeLaHoja({ presentaciones, llevaLote: true, vence: true, yo: 'yo', base: { productId: 7 }, alGuardar, alSalir, ...mas, mandar }));
    const h = () => r.result.current;
    const llenar = (lote, cajas) => { const k = h().abierto; act(() => h().cambiar(k, { lote, vence: '08/28' })); act(() => h().cambiarPor(k, '1', { cantidad: String(cajas) })); };
    return { h, mandar, alGuardar, alSalir, llenar, r };
};
beforeEach(() => { localStorage.clear(); anular.mockReset(); anular.mockResolvedValue({ error: null }); });

describe('la hoja con varios lotes', () => {
    it('«Sumar» guarda: la respuesta no se vuelve a preguntar', async () => {
        const { h, mandar, alGuardar, llenar } = montar({ ya: [guardada] });
        llenar('A1', 1);
        await act(async () => h().guardar());
        expect(h().pregunta.opciones.map((o) => o.texto)).toEqual(['Sumar: quedan 3', 'Corregir: quedan 1']);
        await act(async () => h().responder('sumar'));
        expect(h().pregunta).toBe(null);
        expect(mandar.mock.calls[0][0]).toMatchObject([{ lote: 'A1', cantidad: 1, reemplaza: [] }]);
        expect(alGuardar).toHaveBeenCalledTimes(1);
    });
    it('«Corregir» reemplaza lo de antes', async () => {
        const { h, mandar, llenar } = montar({ ya: [guardada] });
        llenar('a1', 1);
        await act(async () => h().guardar());
        await act(async () => h().responder('corregir'));
        expect(mandar.mock.calls[0][0][0].reemplaza).toEqual([9]);
    });
    it('si un lote falla, los demás no se mandan otra vez', async () => {
        let vuelta = 0;
        const { h, mandar, alGuardar, llenar } = montar({ mandar: async (l) => (vuelta++ ? bien(l) : { guardadas: l.slice(0, 1), rechazadas: [{ ...l[1], error: 'Revisa el vencimiento.' }], sinSenal: false, avisos: [] }) });
        llenar('A1', 1); act(() => h().otroLote()); llenar('B2', 4);
        await act(async () => h().guardar());
        expect(alGuardar).not.toHaveBeenCalled();
        expect(h().renglones.map((r) => r.lote)).toEqual(['B2']);
        expect(h().error.texto).toContain('Lo demás ya se guardó');
        await act(async () => h().guardar());
        expect(mandar.mock.calls[1][0].map((l) => l.lote)).toEqual(['B2']);
        expect(mandar.mock.calls[1][0][0].clave).toBe(mandar.mock.calls[0][0][1].clave);
    });
    it('la que entró sin respuesta no pregunta «Sumar» al guardarla otra vez', async () => {
        let vuelta = 0; const ya = [];
        const { h, mandar, alGuardar, llenar, r } = montar({ ya, mandar: async (l) => (vuelta++ ? bien(l) : { guardadas: [], rechazadas: l.map((x) => ({ ...x, error: 'Sin señal', mandada: x.clave })), sinSenal: false, avisos: [] }) });
        llenar('A1', 1);
        await act(async () => h().guardar());
        ya.push({ ...guardada, cantidad: 1, clave: mandar.mock.calls[0][0][0].clave });
        r.rerender();
        await act(async () => h().guardar());
        expect(h().pregunta).toBe(null);
        expect(alGuardar).toHaveBeenCalledTimes(1);
    });
    it('la presentación que ya entró se ve como guardada, aunque la otra falle', async () => {
        let vuelta = 0; const ya = [];
        const mandar = async (l) => {
            vuelta += 1;
            const mal = (x) => ({ ...x, error: 'No', mandada: `m${vuelta}-${x.value}` });
            return vuelta === 1 ? { guardadas: [], rechazadas: l.map(mal), sinSenal: false, avisos: [] } : { guardadas: l.slice(0, 1), rechazadas: l.slice(1).map(mal), sinSenal: false, avisos: [] };
        };
        const { h, llenar, r } = montar({ ya, mandar });
        llenar('A1', 1); act(() => h().cambiarPor(h().abierto, '2', { cantidad: '3' }));
        await act(async () => h().guardar());
        ya.push({ ...guardada, cantidad: 1, clave: 'm1-1' });
        await act(async () => h().guardar());
        r.rerender();
        expect(h().anotados.map((l) => l.id)).toEqual([9]);
        expect(h().renglones[0].mandadas).toEqual({ 2: ['m1-2', 'm2-2'] });
    });
    it('el teclado no se pierde: vuelve al lote que falló, o a «Otro lote» al no salir', async () => {
        vi.useFakeTimers();
        const enfocar = vi.fn();
        const { h, llenar } = montar({ enfocar, mandar: async (l) => ({ guardadas: [], rechazadas: l.map((x) => ({ ...x, error: 'No' })), sinSenal: false, avisos: [] }) });
        llenar('A1', 1);
        act(() => h().salir()); act(() => h().responder(null)); act(() => vi.advanceTimersByTime(100));
        expect(enfocar).toHaveBeenLastCalledWith('otro');
        await act(async () => h().guardar()); act(() => vi.advanceTimersByTime(100));
        expect(enfocar).toHaveBeenLastCalledWith('lote');
        vi.useRealTimers();
    });
    it('salir con algo escrito pregunta, y lo escrito vuelve al abrir', () => {
        const a = montar({ borrador: 'hoja:7' });
        a.llenar('A1', 1);
        act(() => a.h().salir());
        expect(a.h().pregunta.titulo).toBe('Falta guardar');
        expect(a.alSalir).not.toHaveBeenCalled();
        a.r.unmount();
        const b = montar({ borrador: 'hoja:7' });
        expect(b.h().recuperado).toBe(true);
        expect(b.h().renglones[0].lote).toBe('A1');
        act(() => b.h().salir()); act(() => b.h().responder('salir'));
        expect(b.alSalir).toHaveBeenCalled();
        b.r.unmount();
        expect(montar({ borrador: 'hoja:7' }).h().recuperado).toBe(false);
    });
    it('Esc quita primero el lote vacío; sin ninguno, sale', () => {
        const { h, alSalir, llenar } = montar();
        llenar('A1', 1); act(() => h().otroLote());
        act(() => h().escapar());
        expect(h().renglones).toHaveLength(1);
        expect(alSalir).not.toHaveBeenCalled();
        act(() => h().escapar());
        expect(h().pregunta.id).toBe('salir');
    });
    it('quitar uno ya guardado lo anula', async () => {
        const { h, r } = montar({ ya: [guardada] });
        act(() => h().abrirAnotado(guardada));
        act(() => h().quitar(h().abierto));
        await act(async () => h().responder('quitar'));
        expect(anular).toHaveBeenCalledWith(9);
        expect(h().anotados).toEqual([]);
        r.unmount();
    });
});
