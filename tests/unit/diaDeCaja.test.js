import { describe, it, expect, vi, beforeEach } from 'vitest';

/* Todo envío de dinero lleva el día de la CAJA abierta (`dia_caja`), nunca el
 * del reloj, y el reintento de ayer sigue diciendo ayer (Revisión, 2026-12-21). */
const invoke = vi.fn();
const rpc = vi.fn();
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { functions: { invoke }, rpc } }));
const { anotarAbono, anotarIngreso, anotarSalida, diaDeLaClave } = await import('@nucleo/data/bolsas');

const dias = () => invoke.mock.calls.map(([, { body }]) => body.dia_caja);
const caja = (dia, abierta = true) => rpc.mockResolvedValue({ data: { ok: true, abierta, dia }, error: null });
const rechazo = (cuerpo) => ({ data: null, error: Object.assign(new Error('x'), { context: { status: 409, json: async () => cuerpo } }) });
const datos = (clave) => ({ sala: 27, monto: 5, concepto: 'x', clave });

beforeEach(() => { invoke.mockReset().mockResolvedValue({ data: { ok: true }, error: null }); rpc.mockReset(); caja('2026-12-21'); });

describe('dia_caja', () => {
    it('va en la salida, el ingreso y el abono: el que trae la pantalla', async () => {
        await anotarSalida({ ...datos('a1'), diaCaja: '2026-12-20' });
        await anotarIngreso({ ...datos('a2'), diaCaja: '2026-12-20' });
        await anotarAbono({ sala: 27, monto: 5, clienteNombre: 'x', venceEl: '2027-01-01', clave: 'a3', diaCaja: '2026-12-20' });
        expect(dias()).toEqual(['2026-12-20', '2026-12-20', '2026-12-20']);
        expect(rpc).not.toHaveBeenCalled();
    });
    it('sin él, el de la caja abierta', async () => {
        await anotarSalida(datos('b1'));
        expect(dias()).toEqual(['2026-12-21']);
        expect(rpc).toHaveBeenCalledWith('caja_estado', { p_branch_id: 27 });
    });
    it('un reintento al día siguiente sigue llevando el primero', async () => {
        invoke.mockResolvedValueOnce({ data: null, error: Object.assign(new Error('red'), { name: 'FunctionsFetchError' }) });
        await anotarSalida(datos('c1'));
        caja('2026-12-22');
        await anotarSalida({ ...datos('c1'), diaCaja: '2026-12-22' });
        expect(dias()).toEqual(['2026-12-21', '2026-12-21']);
        expect(diaDeLaClave('c1')).toBe('2026-12-21');
    });
    it('con otro_dia y no_salio se suelta el día; si puede haber salido, no', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'otro_dia', no_salio: true, error: 'Es de otro día.' }));
        const r = await anotarSalida({ ...datos('d1'), diaCaja: '2026-12-20' });
        expect(r.error).toMatchObject({ codigo: 'otro_dia', noSalio: true });
        expect(diaDeLaClave('d1')).toBe(null);
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'otro_dia', error: 'Es de otro día.' }));
        await anotarSalida({ ...datos('d2'), diaCaja: '2026-12-20' });
        expect(diaDeLaClave('d2')).toBe('2026-12-20');
    });
    it('con la caja cerrada, o sin poder leerla, no inventa un día', async () => {
        caja('2026-12-21', false); await anotarSalida(datos('e1'));
        rpc.mockRejectedValue(new Error('red')); await anotarSalida(datos('e2'));
        expect(dias()).toEqual([undefined, undefined]);
    });
});
