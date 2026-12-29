import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { leerHistoricos } = vi.hoisted(() => ({ leerHistoricos: vi.fn() }));
vi.mock('@nucleo/data/historico', () => ({ leerHistoricos, leerSalasExtraDeMinMax: vi.fn() }));

import { historicoSegunFechas, nombreDeLaLista, useSucursalesDeMetas } from '@nucleo/hooks/useHistoricos';

const LISTA = [{ id: 1, name: 'Uno' }];

describe('el nombre de una sucursal', () => {
    beforeEach(() => { leerHistoricos.mockReset(); leerHistoricos.mockResolvedValue({ data: [{ id: 1, nombre: 'Otro' }, { id: 9, nombre: 'Nueve' }], error: null }); });

    it('manda el de la lista; si no viene, el del histórico', async () => {
        const { result } = renderHook(() => useSucursalesDeMetas(LISTA, true));
        await waitFor(() => expect(result.current.nombre(9)).toBe('Nueve'));
        expect(result.current.nombre('1')).toBe('Uno');
        expect(result.current.nombre(7)).toBe('Sucursal 7');
    });

    it('a quien no le toca, ni se pregunta', () => {
        const { result } = renderHook(() => useSucursalesDeMetas(LISTA, false));
        expect(leerHistoricos).not.toHaveBeenCalled();
        expect(result.current.nombre(9)).toBe('Sucursal 9');
    });

    it('la bitácora guarda el de la lista', () => {
        expect(nombreDeLaLista(LISTA, 1)).toBe('Uno');
        expect(nombreDeLaLista(LISTA, 9)).toBe('Sucursal 9');
    });

    it('las opciones de Metas suman el histórico sin repetir', async () => {
        const lista = [{ id: 2, name: 'Dos' }, { id: 1, name: 'Uno' }];
        leerHistoricos.mockResolvedValue({ data: [{ id: 2, nombre: 'Otro' }, { id: 9, nombre: 'Nueve' }], error: null });
        const { result } = renderHook(() => useSucursalesDeMetas(lista, true));
        await waitFor(() => expect(result.current.opciones).toHaveLength(2));
        expect(result.current.opciones).toEqual(expect.arrayContaining([{ value: '2', label: 'Dos' }, { value: '9', label: 'Nueve' }]));
    });
});

describe('Ventas: qué lectura toca según las fechas', () => {
    const H = { id: 9, nombre: 'Nueve' };
    const enLista = [{ id: 9, name: 'Nueve', opening_date: '2026-03-10' }];

    it('fuera de la lista de sucursales, siempre el histórico', () => {
        expect(historicoSegunFechas(H, [], '2026-03-01', '2026-03-31')).toEqual({ historica: H, corte: null });
        expect(historicoSegunFechas(null, enLista, '2026-03-01', '2026-03-31')).toEqual({ historica: null, corte: null });
    });

    it('en la lista: antes de esa fecha el histórico, después lo propio, y avisa si el rango abarca los dos', () => {
        expect(historicoSegunFechas(H, enLista, '2026-02-01', '2026-03-09')).toEqual({ historica: H, corte: null });
        expect(historicoSegunFechas(H, enLista, '2026-03-10', '2026-03-31')).toEqual({ historica: null, corte: null });
        expect(historicoSegunFechas(H, enLista, '2026-03-01', '2026-03-10')).toEqual({ historica: null, corte: '2026-03-10' });
    });
});
