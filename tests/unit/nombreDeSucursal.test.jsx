import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { leerHistoricos } = vi.hoisted(() => ({ leerHistoricos: vi.fn() }));
vi.mock('@nucleo/data/historico', () => ({ leerHistoricos, leerSalasExtraDeMinMax: vi.fn() }));

import { nombreDeLaLista, useNombreDeSucursal } from '@nucleo/hooks/useHistoricos';

const LISTA = [{ id: 1, name: 'Uno' }];

describe('el nombre de una sucursal', () => {
    beforeEach(() => { leerHistoricos.mockReset(); leerHistoricos.mockResolvedValue({ data: [{ id: 1, nombre: 'Otro' }, { id: 9, nombre: 'Nueve' }], error: null }); });

    it('manda el de la lista; si no viene, el del histórico', async () => {
        const { result } = renderHook(() => useNombreDeSucursal(LISTA, true));
        await waitFor(() => expect(result.current(9)).toBe('Nueve'));
        expect(result.current('1')).toBe('Uno');
        expect(result.current(7)).toBe('Sucursal 7');
    });

    it('a quien no le toca, ni se pregunta', () => {
        const { result } = renderHook(() => useNombreDeSucursal(LISTA, false));
        expect(leerHistoricos).not.toHaveBeenCalled();
        expect(result.current(9)).toBe('Sucursal 9');
    });

    it('la bitácora guarda el de la lista', () => {
        expect(nombreDeLaLista(LISTA, 1)).toBe('Uno');
        expect(nombreDeLaLista(LISTA, 9)).toBe('Sucursal 9');
    });
});
