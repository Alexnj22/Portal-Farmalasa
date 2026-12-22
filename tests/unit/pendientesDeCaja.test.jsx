import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, invoke } = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc, functions: { invoke } } }));

const { fetchPendientesDeCaja, resolverPendienteDeCaja } = await import('@nucleo/data/pendientesDeCaja');
const { candidatosDe, dondeSeResuelve, numeroDeAbono, rotuloDeAbono, queFaltaParaResolver, textoDelRechazo } = await import('@nucleo/utils/pendientesDeCaja');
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
    it('no poder leer el permiso no es «no», y la siguiente lectura lo corrige', async () => {
        let permiso = { data: null, error: { message: 'red' } };
        rpc.mockImplementation(async (f) => (f === 'caja_puede_resolver' ? permiso : { data: [{ id: '1' }], error: null }));
        const { result } = renderHook(() => usePendientesDeCaja(27, 0));
        await waitFor(() => expect(result.current.filas).toHaveLength(1));
        expect(result.current.puede).toBeNull();
        expect(dondeSeResuelve({ donde: 'resolver' }, null)).toContain('No se pudo revisar');
        permiso = { data: true, error: null };
        act(() => result.current.recargar());
        await waitFor(() => expect(result.current.puede).toBe(true));
    });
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
    it('el tiempo agotado de la plataforma contesta sin `ok`: tampoco es un rechazo', async () => {
        invoke.mockResolvedValue(rechazo({ code: 'WORKER_LIMIT', message: 'x' }));
        expect(await resolverPendienteDeCaja({ clase: 'cobro_credito', id: 'k', decision: 'entro', motivo: MOTIVO })).toMatchObject({ ok: false, codigo: 'NO_SE_SABE' });
    });
    it('sin red contra la base no sale el texto crudo', async () => {
        rpc.mockResolvedValue({ data: null, error: { message: 'TypeError: Failed to fetch' } });
        const r = await resolverPendienteDeCaja({ clase: 'solventacion', id: 7, decision: 'cobrada', motivo: MOTIVO });
        expect(r).toEqual({ ok: false, codigo: 'NO_SE_SABE', error: '' });
        expect(textoDelRechazo(r)).toBe('No hubo respuesta. Guarda otra vez: no se repite.');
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
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_ENCONTRADO', encontrados: [{ credito: 88, abono: 501 }] }));
        const { result } = renderHook(() => useResolverPendiente(credito));
        llenar(result, 'no_entro');
        await act(() => result.current.enviar());
        expect(result.current).toMatchObject({ decision: 'entro', abonos: [{ credito: '88', abono: '501' }], resultado: null });
        expect(invoke).toHaveBeenCalledTimes(1);
    });
    it('si la caja tiene varios, el formulario los trae TODOS', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_ENCONTRADO', encontrados: [{ credito: '88', abono: '501' }, { credito: '89', abono: '502' }] }))
            .mockResolvedValueOnce({ data: { ok: true, queda: 'hecho' }, error: null });
        const { result } = renderHook(() => useResolverPendiente(credito));
        llenar(result, 'no_entro');
        await act(() => result.current.enviar());
        await act(() => result.current.enviar());
        expect(invoke.mock.calls[1][1].body).toMatchObject({ decision: 'entro', abonos: [{ credito: '88', abono: '501' }, { credito: '89', abono: '502' }] });
    });
    it('lo encontrado se suma a lo que ya se escribió', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_ENCONTRADO', encontrados: [{ credito: '89', abono: '502' }] }))
            .mockResolvedValueOnce({ data: { ok: true, queda: 'hecho' }, error: null });
        const { result } = renderHook(() => useResolverPendiente(credito));
        llenar(result, 'entro');
        act(() => { result.current.cambiarAbono(0, 'credito', '88'); result.current.cambiarAbono(0, 'abono', '501'); });
        await act(() => result.current.enviar());
        await act(() => result.current.enviar());
        expect(invoke.mock.calls[1][1].body.abonos).toEqual([{ credito: '88', abono: '501' }, { credito: '89', abono: '502' }]);
    });
    it('en «sí entró» los parecidos se confirman como de otro cobro', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_DUDOSO', dudosos: [{ credito: '89', abono: null, monto: 5, forma: 'EFECTIVO', fecha: null, documento: null }] }))
            .mockResolvedValueOnce({ data: { ok: true, queda: 'hecho' }, error: null });
        const { result } = renderHook(() => useResolverPendiente(credito));
        llenar(result, 'entro');
        act(() => { result.current.cambiarAbono(0, 'credito', '88'); result.current.cambiarAbono(0, 'abono', '501'); });
        await act(() => result.current.enviar());
        expect(result.current.falta?.campo).toBe('dudosos');
        act(() => result.current.setEsOtro(true));
        await act(() => result.current.enviar());
        expect(invoke.mock.calls[1][1].body).toMatchObject({ decision: 'entro', revisado: true });
    });
    it('uno con la marca del cobro no se confirma ni se salta', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_MARCADO', dudosos: [{ credito: '89', abono: null, monto: 5 }] }));
        const { result } = renderHook(() => useResolverPendiente(credito));
        llenar(result, 'no_entro');
        await act(() => result.current.enviar());
        act(() => result.current.setEsOtro(true));
        expect(result.current.falta).not.toBeNull();
    });
    it('en el mostrador, el que vuelve tras «ninguno es» ya no se puede descartar', async () => {
        const dudosos = [{ n: 1, monto: 5, candidatos: [{ erp_id: null, monto: 5 }, { erp_id: 7, monto: 5 }] }];
        invoke.mockResolvedValue(rechazo({ ok: false, codigo: 'ABONO_DUDOSO', dudosos }));
        const { result } = renderHook(() => useResolverPendiente({ clase: 'abonos_mostrador', id: '4' }));
        act(() => result.current.setMotivo(MOTIVO));
        await act(() => result.current.enviar());
        expect(result.current.sinDescartar).toEqual([]);
        act(() => result.current.elegir(1, null));
        await act(() => result.current.enviar());
        expect(result.current.sinDescartar).toEqual([1]);
        expect(candidatosDe(dudosos[0]).elegibles).toHaveLength(1);
    });
    it('se perdió la respuesta: al guardar otra vez se ve el dinero que faltó', async () => {
        invoke.mockResolvedValueOnce({ data: null, error: { name: 'FunctionsFetchError' } })
            .mockResolvedValueOnce({ data: { ok: true, queda: 'hecho', faltan: [{ credito: '90', monto: 10 }], aviso: 'x' }, error: null });
        const { result } = renderHook(() => useResolverPendiente({ clase: 'cobro_credito', id: 'k' }));
        llenar(result, 'no_entro');
        await act(() => result.current.enviar());
        expect(result.current).toMatchObject({ falta: null, resultado: null });
        await act(() => result.current.enviar());
        expect(result.current.resultado.faltan).toHaveLength(1);
        expect(invoke.mock.calls[1][1].body).toEqual(invoke.mock.calls[0][1].body);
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
    it('quitar un abono olvida «son de otro cobro»: con otra cuenta se vuelve a preguntar', async () => {
        invoke.mockResolvedValueOnce(rechazo({ ok: false, codigo: 'ABONO_DUDOSO', dudosos: [{ abono: 1 }] }))
            .mockResolvedValueOnce({ data: { ok: true, queda: 'aplicado' }, error: null });
        const { result } = renderHook(() => useResolverPendiente(credito));
        act(() => { result.current.setDecision('entro'); result.current.setMotivo(MOTIVO); result.current.agregarAbono(); });
        act(() => { result.current.cambiarAbono(0, 'credito', '501'); result.current.cambiarAbono(0, 'abono', '9001'); });
        act(() => { result.current.cambiarAbono(1, 'credito', '502'); result.current.cambiarAbono(1, 'abono', '9002'); });
        await act(() => result.current.enviar());
        act(() => result.current.setEsOtro(true));
        act(() => result.current.quitarAbono(1));
        expect(result.current).toMatchObject({ esOtro: false, dudosos: [] });
        await act(() => result.current.enviar());
        expect(invoke.mock.calls[1][1].body.abonos).toHaveLength(1);
        expect(invoke.mock.calls[1][1].body.revisado).not.toBe(true);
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
