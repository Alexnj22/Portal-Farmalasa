import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, invoke } = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc, functions: { invoke } } }));

const { fetchPendientesDeCaja, resolverPendienteDeCaja } = await import('@nucleo/data/pendientesDeCaja');
const { dondeSeResuelve, numeroDeAbono, rotuloDeAbono, queFaltaParaResolver, textoDelRechazo } = await import('@nucleo/utils/pendientesDeCaja');
const { usePendientesDeCaja } = await import('@nucleo/hooks/usePendientesDeCaja');
const { useResolverPendiente } = await import('@nucleo/hooks/useResolverPendiente');

const rechazo = (cuerpo) => ({ data: null, error: { message: 'x', context: { json: async () => cuerpo } } });
const MOTIVO = 'Revisé los abonos en la caja';
beforeEach(() => { rpc.mockReset(); invoke.mockReset(); });

describe('leer lo pendiente', () => {
    it('sin la función instalada no es una falla: no hay nada que decir', async () => {
        rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'no existe' } });
        expect(await fetchPendientesDeCaja(27)).toMatchObject({ ok: false, instalada: false });
    });
    it('una lectura que falla no borra lo que ya se veía', async () => {
        let leer = { data: [{ id: '1' }], error: null };
        rpc.mockImplementation(async (f) => (f === 'caja_puede_resolver' ? { data: true, error: null } : leer));
        const { result } = renderHook(() => usePendientesDeCaja(27, 0));
        await waitFor(() => expect(result.current.filas).toHaveLength(1));
        leer = { data: null, error: { message: 'red' } };
        act(() => result.current.recargar());
        await waitFor(() => expect(result.current.fallo).toBe(true));
        expect(result.current.filas).toHaveLength(1);
        expect(result.current.puede).toBe(true);
    });
});

describe('quién y dónde', () => {
    it('sin permiso dice que lo resuelve administración', () => {
        expect(dondeSeResuelve({ donde: 'resolver' }, false)).toBe('Lo resuelve administración.');
        expect(dondeSeResuelve({ donde: 'resolver' }, true)).toBeNull();
    });
    it('un cobro de crédito que se resuelve en otra pantalla lo dice, también con permiso', () => {
        expect(dondeSeResuelve({ clase: 'cobro_credito', donde: 'cuentas_por_cobrar' }, true)).toContain('Cuentas por cobrar');
    });
});

describe('resolver', () => {
    it('el mostrador va por la base y el error trae su código', async () => {
        rpc.mockResolvedValue({ data: null, error: { message: 'TODAVIA_NO' } });
        const r = await resolverPendienteDeCaja({ clase: 'cobro_mostrador', id: 7, decision: 'cobrada', motivo: MOTIVO });
        expect(rpc).toHaveBeenCalledWith('caja_resolver_pendiente', { p_clase: 'cobro_mostrador', p_id: '7', p_decision: 'cobrada', p_motivo: MOTIVO });
        expect(textoDelRechazo(r)).toBe('Todavía se está intentando. Espera media hora.');
    });
    it('los dos «no» y «sí» del crédito van por la caja, no por la base', async () => {
        invoke.mockResolvedValue({ data: { ok: true, queda: 'soltado' }, error: null });
        await resolverPendienteDeCaja({ clase: 'cobro_credito', id: 'k', decision: 'no_entro', motivo: MOTIVO });
        expect(rpc).not.toHaveBeenCalled();
        expect(invoke.mock.calls[0][1].body).toEqual({ accion: 'resolver_envio', clave: 'k', decision: 'no_entro', motivo: MOTIVO });
    });
    it('sin respuesta no dice que falló: no se sabe', async () => {
        invoke.mockResolvedValue({ data: null, error: { name: 'FunctionsFetchError', message: 'x' } });
        const r = await resolverPendienteDeCaja({ clase: 'cobro_credito', id: 'k', decision: 'no_entro', motivo: MOTIVO });
        expect(r).toMatchObject({ ok: false, codigo: 'NO_SE_SABE' });
    });
    it('un error crudo de la base no llega a la pantalla', () => {
        expect(textoDelRechazo({ error: 'function caja_resolver_pendiente(text) does not exist' })).toBe('No se pudo guardar. Vuelve a intentarlo.');
        expect(textoDelRechazo({ error: 'El abono n.º 5 ya está anotado como otro cobro.' })).toContain('ya está anotado');
    });
});

describe('un abono de la caja', () => {
    it('el parecido de un crédito y el candidato del mostrador vienen con nombres distintos', () => {
        expect(rotuloDeAbono({ credito: '88', abono: '501', monto: 5, fecha: '2026-12-20', documento: null })).toBe('Abono 501 · crédito 88 · $5.00 · 20/12');
        const candidato = { erp_id: 501, fecha: '2026-12-20', hora: '13:06:00', forma: 'EFECTIVO', documento: 'R-9', monto: 5 };
        expect(numeroDeAbono(candidato)).toBe('501');
        expect(rotuloDeAbono(candidato)).toContain('efectivo · 20/12 · 1:06');
    });
    it('sin número ni fecha lo dice, no lo deja en blanco', () => {
        expect(rotuloDeAbono({ credito: '88', abono: null, monto: 5, fecha: null })).toBe('Abono sin número · crédito 88 · $5.00');
    });
});

describe('el formulario', () => {
    const credito = { clase: 'cobro_credito', id: 'k' };
    const llenar = (r, d) => { act(() => r.current.setDecision(d)); act(() => r.current.setMotivo(MOTIVO)); };

    it('un número a medias no deja guardar', () => {
        const base = { clase: 'cobro_credito', decision: 'entro', motivo: MOTIVO };
        expect(queFaltaParaResolver({ ...base, abonos: [{ credito: '1', abono: '2' }, { credito: '3', abono: '' }] })?.campo).toBe('abonos');
        expect(queFaltaParaResolver({ ...base, abonos: [{ credito: '1', abono: '2' }] })).toBeNull();
        expect(queFaltaParaResolver({ ...base, abonos: [{ credito: '1', abono: '2' }, { credito: '3', abono: '2' }] })?.texto).toContain('repetido');
    });
    it('se dijo «no entró» y sí está: pasa a «sí entró» con los números, sin guardar solo', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_ENCONTRADO', credito: 88, abono: 501 }));
        const { result } = renderHook(() => useResolverPendiente(credito));
        llenar(result, 'no_entro');
        await act(() => result.current.enviar());
        expect(result.current).toMatchObject({ decision: 'entro', abonos: [{ credito: '88', abono: '501' }], resultado: null });
        expect(invoke).toHaveBeenCalledTimes(1);
    });
    it('con parecidos hay que decir que son de otro cobro para repetirlo', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_DUDOSO', dudosos: [{ credito: 88, abono: 501, monto: 5 }] }))
            .mockResolvedValueOnce({ data: { ok: true, queda: 'soltado' }, error: null });
        const { result } = renderHook(() => useResolverPendiente(credito));
        llenar(result, 'no_entro');
        await act(() => result.current.enviar());
        expect(result.current.falta?.campo).toBe('dudosos');
        expect(await act(() => result.current.enviar())).toBeNull();
        act(() => result.current.setEsOtro(true));
        await act(() => result.current.enviar());
        expect(invoke.mock.calls[1][1].body.revisado).toBe(true);
        expect(result.current.resultado.queda).toBe('soltado');
    });
    it('cambiar la respuesta olvida «son de otro cobro»', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_DUDOSO', dudosos: [{ abono: 1 }] }));
        const { result } = renderHook(() => useResolverPendiente(credito));
        llenar(result, 'no_entro');
        await act(() => result.current.enviar());
        act(() => result.current.setEsOtro(true));
        act(() => result.current.setDecision('entro'));
        expect(result.current).toMatchObject({ esOtro: false, dudosos: [] });
    });
    it('los abonos del mostrador: cada uno se elige, y «ninguno es» viaja como null', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_DUDOSO', dudosos: [{ n: 0, monto: 5, candidatos: [{ erp_id: '9', monto: 5 }] }, { n: 1, monto: 5, candidatos: [{ erp_id: '9', monto: 5 }] }] }))
            .mockResolvedValueOnce({ data: { ok: true, queda: 'hecho' }, error: null });
        const { result } = renderHook(() => useResolverPendiente({ clase: 'abonos_mostrador', id: 4 }));
        act(() => result.current.setMotivo(MOTIVO));
        await act(() => result.current.enviar());
        act(() => { result.current.elegir(0, '9'); });
        expect(result.current.falta?.campo).toBe('dudosos');
        act(() => { result.current.elegir(1, '9'); });
        expect(result.current.falta?.texto).toContain('no puede ser dos');
        act(() => { result.current.elegir(1, null); });
        await act(() => result.current.enviar());
        expect(invoke.mock.calls[1][1].body).toEqual({ accion: 'resolver_abonos_mostrador', id: '4', motivo: MOTIVO, abonos: [{ n: 0, abono: '9' }, { n: 1, abono: null }] });
    });
});
