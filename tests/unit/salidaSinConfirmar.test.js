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
    esSinConfirmar, guardarSalidaSinConfirmar, leerSalidaSinConfirmar, olvidarSalidaSinConfirmar,
    nuevaClaveDeEnvio, textoPendiente,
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

    it('un rechazo de verdad (400 con motivo) sí es un «no»', async () => {
        respuesta.actual = () => ({ data: null, error: errorHttp(400, { ok: false, error: 'No alcanza.' }) });
        const r = await anotarSalida({ sala: 1, monto: 5, concepto: 'x', clave: 'k1' });
        expect(esSinConfirmar(r)).toBe(false);
        expect(r.error.message).toBe('No alcanza.');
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
