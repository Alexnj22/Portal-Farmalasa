import { describe, it, expect, vi, beforeEach } from 'vitest';

/* Todo envío de dinero lleva el día de la CAJA abierta (`dia_caja`), nunca el
 * del reloj, y el reintento de ayer sigue diciendo ayer (Revisión, 2026-12-21). */
const invoke = vi.fn();
const rpc = vi.fn();
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { functions: { invoke }, rpc } }));
const { anotarAbono, anotarIngreso, anotarSalida, diaDeLaClave } = await import('@nucleo/data/bolsas');

const { instalarPreguntaDeDia } = await import('@nucleo/utils/preguntaDiaDeCaja');

const envios = () => invoke.mock.calls.map(([, { body }]) => body).filter((b) => b.accion !== 'estado');
const dias = () => envios().map((b) => b.dia_caja);
const caja = (dia, abierta = true, avisa = true) => rpc.mockImplementation(async (fn) => ({ data: fn === 'caja_avisar_de_otro_dia' ? avisa : { ok: true, abierta, dia }, error: null }));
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
    it('con otro_dia y nadie que pregunte, la clave sigue en su día: el siguiente toque no entra en la de hoy', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'otro_dia', no_salio: true, error: 'Es de otro día.' }));
        const r = await anotarSalida({ ...datos('d1'), diaCaja: '2026-12-20' });
        expect(r.error).toMatchObject({ codigo: 'otro_dia', noSalio: true });
        expect(diaDeLaClave('d1')).toBe('2026-12-20');
        await anotarSalida({ ...datos('d1'), diaCaja: '2026-12-21' });
        expect(dias()).toEqual(['2026-12-20', '2026-12-20']);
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

describe('la caja contesta que es de otro día', () => {
    const OTRO = rechazo({ ok: false, codigo: 'otro_dia', no_salio: true, error: 'Es de otro día.' });
    const ayer = (clave, mas) => ({ ...datos(clave), diaCaja: '2026-12-20', ...mas });
    const pregunta = vi.fn();
    let quitar;
    beforeEach(() => { pregunta.mockReset(); quitar?.(); quitar = instalarPreguntaDeDia(pregunta); invoke.mockImplementation(async (_, { body }) => (body.accion === 'estado' ? { data: { ok: true, abierta: true, dia: '2026-12-21' }, error: null } : { data: { ok: true }, error: null })).mockResolvedValueOnce(OTRO); });

    it('pregunta diciendo de qué día era; «Sí» lo manda con el día nuevo y la misma clave', async () => {
        pregunta.mockResolvedValue(true);
        expect((await anotarSalida(ayer('p1'))).ok).toBe(true);
        expect(pregunta.mock.calls[0][0].texto).toContain('20/12');
        expect(dias()).toEqual(['2026-12-20', '2026-12-21']);
        expect(envios()[1].clave_envio).toBe('p1');
    });
    it('«No» no lo manda y avisa; insistir vuelve a preguntar', async () => {
        pregunta.mockResolvedValue(false);
        const r = await anotarIngreso(ayer('p2'));
        expect(envios()).toHaveLength(1);
        expect(r.error).toMatchObject({ noFueHoy: true, noSalio: true });
        expect(r.error.message).toContain('Ya se avisó');
        expect(rpc).toHaveBeenCalledWith('caja_avisar_de_otro_dia', expect.objectContaining({ p_branch_id: 27, p_dia: '2026-12-20', p_sentido: 'ENTRADA', p_monto: 5 }));
        invoke.mockResolvedValueOnce(OTRO);
        await anotarIngreso({ ...ayer('p2'), diaCaja: '2026-12-21' });
        expect(dias()).toEqual(['2026-12-20', '2026-12-20']);
        expect(pregunta).toHaveBeenCalledTimes(2);
    });
    it('si la caja ya cerró, no lo manda y lo dice', async () => {
        pregunta.mockResolvedValue(true);
        invoke.mockResolvedValueOnce({ data: { ok: true, abierta: false }, error: null });
        expect((await anotarSalida(ayer('p7'))).error.message).toContain('no está abierta');
        expect(envios()).toHaveLength(1);
    });
    it('sin poder avisar no dice que avisó', async () => {
        pregunta.mockResolvedValue(false); caja('2026-12-21', true, false);
        expect((await anotarSalida(ayer('p3'))).error.message).toContain('Avísale');
    });
    it('una mixta no se manda de nuevo sola: su parte de la bolsa ya se anuló', async () => {
        pregunta.mockResolvedValue(true);
        const conBolsa = (mas) => invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'otro_dia', no_salio: true, error: 'Es de otro día.', ...mas }));
        invoke.mockReset().mockResolvedValue({ data: { ok: true, abierta: true, dia: '2026-12-21' }, error: null });
        conBolsa({ bolsa_anulada: true });
        const r = await anotarSalida(ayer('p4', { operacionBolsa: 9 }));
        expect(envios()).toHaveLength(1);
        expect(r.error).toMatchObject({ noSalio: true, diaCaja: '2026-12-21' });
        expect(r.error.message).toContain('se anuló');
        // Sin que el servidor lo diga, no se afirma que la bolsa se anuló.
        conBolsa();
        expect((await anotarSalida(ayer('p4b', { operacionBolsa: 9 }))).error.message).not.toContain('se anuló');
    });
    it('el reenvío de una sin confirmar no pregunta', async () => {
        const r = await anotarSalida(ayer('p5', { preguntarDia: false }));
        expect(pregunta).not.toHaveBeenCalled();
        expect(r.error.codigo).toBe('otro_dia');
    });
    it('puede haber salido (sin no_salio): ni pregunta ni reenvía', async () => {
        invoke.mockReset().mockResolvedValue(rechazo({ ok: false, codigo: 'otro_dia', error: 'Es de otro día.' }));
        await anotarSalida(ayer('p6'));
        expect(pregunta).not.toHaveBeenCalled();
        expect(envios()).toHaveLength(1);
    });
});
