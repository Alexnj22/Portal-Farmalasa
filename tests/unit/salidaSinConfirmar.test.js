import { describe, it, expect, vi, beforeEach } from 'vitest';

/* La salida que la caja no confirmó (2026-12-21). Lo que no se puede romper:
 * una respuesta que no llegó NO es un «no», y lo guardado sobrevive al diálogo
 * para volver a mandarlo con la MISMA clave. */

const respuesta = { actual: null };
vi.mock('@nucleo/supabaseClient', () => ({
    supabase: { functions: { invoke: vi.fn(async () => respuesta.actual()) } },
}));

const { anotarSalida, anotarIngreso } = await import('@nucleo/data/bolsas');
const {
    esSinConfirmar, noSalio, guardarSalidaSinConfirmar, leerSalidaSinConfirmar, olvidarSalidaSinConfirmar,
    nuevaClaveDeEnvio, textoPendiente, conMotivo,
} = await import('@nucleo/utils/salidaSinConfirmar');

const errorHttp = (status, cuerpo) => Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    name: 'FunctionsHttpError',
    context: { status, json: async () => { if (cuerpo === undefined) throw new Error('no es JSON'); return cuerpo; } },
});

describe('operar-caja: cuándo no se sabe si salió', () => {
    it('el 504 con sin_confirmar de la función viaja marcado', async () => {
        respuesta.actual = () => ({ data: null, error: errorHttp(504, { ok: false, sin_confirmar: true, error: 'La caja no contestó.' }) });
        const r = await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' });
        expect(esSinConfirmar(r)).toBe(true);
        expect(r.error.message).toBe('La caja no contestó.');
    });

    it('un 504 del camino, sin cuerpo, tampoco es un «no»', async () => {
        respuesta.actual = () => ({ data: null, error: errorHttp(504) });
        expect(esSinConfirmar(await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' }))).toBe(true);
    });

    it('la red cortada tampoco', async () => {
        respuesta.actual = () => ({ data: null, error: Object.assign(new Error('Failed to send a request'), { name: 'FunctionsFetchError' }) });
        expect(esSinConfirmar(await anotarIngreso({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' }))).toBe(true);
    });

    it('un rechazo con no_salio es el único «no»', async () => {
        respuesta.actual = () => ({ data: null, error: errorHttp(400, { ok: false, no_salio: true, error: 'No alcanza.' }) });
        const r = await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' });
        expect(noSalio(r)).toBe(true);
        expect(esSinConfirmar(r)).toBe(false);
        expect(r.error.message).toBe('No alcanza.');
    });

    it('500, 503 y 409 sin la marca siguen pendientes (D1)', async () => {
        for (const st of [500, 503, 409, 400]) {
            respuesta.actual = () => ({ data: null, error: errorHttp(st, { ok: false, error: 'Algo pasó.' }) });
            expect(esSinConfirmar(await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' }))).toBe(true);
        }
    });

    it('un 502 CON cuerpo manda el cuerpo, no el código (D3)', async () => {
        respuesta.actual = () => ({ data: null, error: errorHttp(502, { ok: false, no_salio: true, error: 'La caja la rechazó.' }) });
        const r = await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' });
        expect(r.error.sinConfirmar).toBeUndefined();
        expect(noSalio(r)).toBe(true);
    });

    it('un ok:false dentro de un 200 también lee la marca', async () => {
        respuesta.actual = () => ({ data: { ok: false, no_salio: true, error: 'No.' }, error: null });
        expect(noSalio(await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' }))).toBe(true);
        respuesta.actual = () => ({ data: { ok: false, error: 'No sé.' }, error: null });
        expect(esSinConfirmar(await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' }))).toBe(true);
    });

    it('la clave y la operación de la bolsa viajan en el cuerpo', async () => {
        const { supabase } = await import('@nucleo/supabaseClient');
        respuesta.actual = () => ({ data: { ok: true, movimiento: { id: 1 } }, error: null });
        await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'misma', operacionBolsa: 9 });
        const body = supabase.functions.invoke.mock.calls.at(-1)[1].body;
        expect(body.clave_envio).toBe('misma');
        expect(body.operacion_bolsa).toBe(9);
    });
});

describe('lo guardado en el equipo', () => {
    beforeEach(() => olvidarSalidaSinConfirmar(3));

    it('sobrevive y se olvida por sucursal', () => {
        guardarSalidaSinConfirmar(3, { clave: 'k', monto: 130, etiqueta: 'Remesa', caja: { sala: 3, clave: 'k' }, bolsa: null });
        expect(leerSalidaSinConfirmar(3)?.caja.clave).toBe('k');
        expect(leerSalidaSinConfirmar(4)).toBeNull();
        olvidarSalidaSinConfirmar(3);
        expect(leerSalidaSinConfirmar(3)).toBeNull();
    });

    it('cada salida estrena clave', () => {
        expect(nuevaClaveDeEnvio('app-')).not.toBe(nuevaClaveDeEnvio('app-'));
        expect(nuevaClaveDeEnvio('app-').startsWith('app-')).toBe(true);
    });

    it('el aviso dice cuánto y qué', () => {
        expect(textoPendiente({ monto: 130, etiqueta: 'Remesa' }, (n) => `$${n}`))
            .toBe('Hay una salida de $130 (Remesa) que la caja no ha confirmado. Confírmala antes de anotar otra.');
    });
});

describe('el motivo del servidor acompaña al aviso', () => {
    it('va delante, con su punto', () => {
        expect(conMotivo('Aviso.', 'Esa boleta ya se usó')).toBe('Esa boleta ya se usó. Aviso.');
        expect(conMotivo('Aviso.', 'Ese vale ya venció.')).toBe('Ese vale ya venció. Aviso.');
    });

    it('sin motivo queda el aviso solo', () => {
        for (const m of [null, undefined, '', '  ', {}, 'Aviso.']) expect(conMotivo('Aviso.', m)).toBe('Aviso.');
    });

    it('se guarda con la salida y sigue al reabrir', () => {
        guardarSalidaSinConfirmar(5, { clave: 'k', monto: 10, etiqueta: 'Remesa', motivo: 'La caja está cerrada.' });
        expect(textoPendiente(leerSalidaSinConfirmar(5), (n) => `$${n}`)).toMatch(/^La caja está cerrada\. Hay una salida de \$10/);
        olvidarSalidaSinConfirmar(5);
    });
});
