import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc: m.rpc, from: m.from } }));
vi.mock('@nucleo/utils/errorMessages', () => ({ mensajeAmigable: vi.fn(() => 'No se pudo.') }));

import { useSalasExtraDeMinMax } from '@nucleo/hooks/useHistoricos';
import { calcularMinMaxDeTodasLasSalas } from '@nucleo/data/stockParams';

const ajuste = vi.fn();
const cuenta = vi.fn();
const despuesDe = vi.fn();
beforeEach(() => {
    [ajuste, cuenta, despuesDe, m.rpc, m.from].forEach((f) => f.mockReset());
    m.rpc.mockImplementation(async (fn) => (fn === 'minmax_salas_extra'
        ? { data: [{ erp: 99, branch_id: 90, nombre: 'Muestra', por_agregar: [] }], error: null } : ajuste()));
    m.from.mockImplementation((t) => {
        if (t === 'historico_sucursal') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ultima_venta: '2026-01-31' }, error: null }) }) }) };
        const q = { select: () => q, eq: () => q, gt: (c, v) => { if (c === 'date') despuesDe(v); return q; }, then: (ok) => ok(cuenta()) };
        return q;
    });
});
const leer = async () => {
    const { result } = renderHook(() => useSalasExtraDeMinMax(true));
    await waitFor(() => expect(result.current).toHaveLength(1));
    return result.current[0];
};

describe('la sucursal de más llega con su etapa', () => {
    it('sin activar no cuenta ventas', async () => {
        ajuste.mockReturnValue({ data: [{ branch_id: 90, estado: 'esperando' }], error: null });
        expect(await leer()).toMatchObject({ etapa: 'espera', con_existencia: false });
        expect(m.from).not.toHaveBeenCalled();
    });

    it('activa: cuenta sólo los días después de su histórico', async () => {
        ajuste.mockReturnValue({ data: [{ branch_id: 90, estado: 'activa', existencia_lista_at: '2026-02-01' }], error: null });
        cuenta.mockReturnValue({ count: 3, error: null });
        expect(await leer()).toMatchObject({ etapa: 'sinCalculo', con_existencia: true });
        expect(despuesDe).toHaveBeenCalledWith('2026-01-31');
    });

    it('con 30 días queda como cualquier otra', async () => {
        ajuste.mockReturnValue({ data: [{ branch_id: 90, estado: 'activa' }], error: null });
        cuenta.mockReturnValue({ count: 30, error: null });
        expect((await leer()).etapa).toBe('normal');
    });

    it('si una lectura falla sigue en la lista, sin afirmar nada', async () => {
        ajuste.mockReturnValue({ data: null, error: { message: 'x' } });
        expect((await leer()).etapa).toBe('sinLeer');
    });
});

it('recalcular todas no cuenta como falla la que aún no tiene ventas', async () => {
    m.rpc.mockImplementation(async (_fn, p) => ({ error: null, data: p.p_erp_sucursal_id === 99 ? { skipped: true, reason: 'sin_ventas_propias' } : { rows: 5 } }));
    expect(await calcularMinMaxDeTodasLasSalas([1, 99])).toEqual({ filas: 5, saltadas: [], fallidas: [] });
});
