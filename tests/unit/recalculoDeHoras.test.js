import { describe, it, expect, vi, beforeEach } from 'vitest';

const { invoke, rpc } = vi.hoisted(() => ({ invoke: vi.fn(), rpc: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { functions: { invoke }, rpc } }));
import { decidirDiasSinMarca, diasDeLaMarca, faltaDecidirElDia, recalcularHorasDelDia, recalcularPorMarcas, TEXTO_DE_HORAS } from '@nucleo/data/recalculoDeHoras';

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

describe('«Trabajó» o «Faltó»', () => {
    const dias = [
        { id: '1', employee_id: 'A', work_date: '2027-01-05' }, { id: '2', employee_id: 'B', work_date: '2027-01-05' }, { id: '3', employee_id: 'A', work_date: '2027-01-06' },
    ];
    beforeEach(() => { invoke.mockReset(); rpc.mockReset(); invoke.mockResolvedValue({ data: { ok: true }, error: null }); rpc.mockResolvedValue({ data: 3, error: null }); vi.spyOn(console, 'error').mockImplementation(() => {}); });

    it('guarda todos juntos y calcula una vez por fecha', async () => {
        expect((await decidirDiasSinMarca(dias, 'TRABAJO')).texto).toBe('Cuentan las horas de su turno.');
        expect(rpc.mock.calls).toEqual([['decidir_dias_sin_marca', { p_ids: ['1', '2', '3'], p_decision: 'TRABAJO' }]]);
        expect(pedidos()).toEqual([['2027-01-05', ['A', 'B']], ['2027-01-06', ['A']]]);
    });
    it('si no se guardó, no calcula nada', async () => {
        rpc.mockResolvedValue({ data: null, error: new Error('x') });
        expect((await decidirDiasSinMarca(dias, 'FALTO')).error).toBeTruthy();
        expect(invoke).not.toHaveBeenCalled();
    });
    it('si el cálculo falla, dice que se actualiza en la madrugada', async () => {
        invoke.mockResolvedValue({ data: null, error: new Error('x') });
        expect((await decidirDiasSinMarca(dias, 'FALTO')).texto).toMatch(/madrugada/);
    });
    it('sólo espera decisión el día sin equipo que nadie decidió', () => {
        const d = { sin_marcador: true, dia_decision: null, status: 'INCOMPLETE' };
        expect([d, { ...d, dia_decision: 'FALTO' }, { ...d, sin_marcador: false }, { ...d, status: 'APPROVED' }].map(faltaDecidirElDia)).toEqual([true, false, false, false]);
    });
});
