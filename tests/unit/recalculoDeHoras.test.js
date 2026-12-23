import { describe, it, expect, vi, beforeEach } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { functions: { invoke } } }));
import { diasDeLaMarca, recalcularHorasDelDia, recalcularPorMarcas, TEXTO_DE_HORAS } from '@nucleo/data/recalculoDeHoras';

const pedidos = () => invoke.mock.calls.map(([, o]) => [o.body.work_date, o.body.employee_ids]);

describe('recalcular las horas al corregir una marca', () => {
    beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue({ data: { ok: true }, error: null }); vi.spyOn(console, 'error').mockImplementation(() => {}); });

    it('el día es el de El Salvador; antes de las 8 también el anterior', () => {
        expect(diasDeLaMarca('2027-01-05T23:30:00Z')).toEqual(['2027-01-05']);
        expect(diasDeLaMarca('2027-01-06T04:30:00Z')).toEqual(['2027-01-05']); // 10:30 p. m.
        expect(diasDeLaMarca('2027-01-05T12:00:00Z')).toEqual(['2027-01-04', '2027-01-05']); // 6 a. m.
        expect(diasDeLaMarca('nada')).toEqual([]);
    });
    it('sólo la persona y el día tocados', async () => {
        expect(await recalcularPorMarcas('A', '2027-01-05T15:00:00Z')).toBe('al_dia');
        expect(pedidos()).toEqual([['2027-01-05', ['A']]]);
    });
    it('al mover una marca de día, los dos', async () => {
        await recalcularPorMarcas('A', '2027-01-05T15:00:00Z', '2027-01-07T15:00:00Z', null);
        expect(pedidos().map(([d]) => d)).toEqual(['2027-01-05', '2027-01-07']);
    });
    it('varias personas en una sola llamada, sin repetir', async () => {
        await recalcularHorasDelDia(['A', 'B', 'A', null], '2027-01-05');
        expect(pedidos()).toEqual([['2027-01-05', ['A', 'B']]]);
    });
    it('si falla no lanza: lo recoge la madrugada', async () => {
        invoke.mockResolvedValueOnce({ data: null, error: new Error('x') });
        expect(await recalcularPorMarcas('A', '2027-01-05T15:00:00Z')).toBe('madrugada');
        invoke.mockRejectedValueOnce(new Error('sin red'));
        expect(await recalcularPorMarcas('A', '2027-01-05T15:00:00Z')).toBe('madrugada');
    });
    it('hoy sigue abierto', async () => {
        invoke.mockResolvedValue({ data: { ok: true, abierto: true }, error: null });
        expect(await recalcularPorMarcas('A', '2027-01-05T15:00:00Z')).toBe('abierto');
    });
    it('cada resultado tiene su texto', () => {
        expect(Object.keys(TEXTO_DE_HORAS).sort()).toEqual(['abierto', 'al_dia', 'madrugada']);
    });
});
