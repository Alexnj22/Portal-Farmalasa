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
    nuevaClaveDeEnvio, textoPendiente, conMotivo, unirPendientes, esDeOtraCaja, esDeOtroDia,
    TEXTO_SIN_CONFIRMAR, avisoDeSalida, motivoDeSalida,
    apartarParaRevisar, leerPorRevisar, quitarPorRevisar,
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
        expect(textoPendiente(unirPendientes(leerSalidaSinConfirmar(5), [])[0], (n) => `$${n}`)).toMatch(/^La caja está cerrada\. Salida de \$10/);
        olvidarSalidaSinConfirmar(5);
    });
});

describe('no es un borrador: sólo se olvida cuando se sabe en qué quedó', () => {
    it('sobrevive a salir, a que entre otra persona y a pasadas las 24 horas', async () => {
        const { borrarTodosLosBorradores, fijarDuenoDeBorradores } = await import('@nucleo/utils/draftUtils');
        guardarSalidaSinConfirmar(8, { clave: 'k8', monto: 20 });
        borrarTodosLosBorradores();
        fijarDuenoDeBorradores('otra-persona');
        vi.useFakeTimers({ now: Date.now() + 3 * 86_400_000 });
        expect(leerSalidaSinConfirmar(8)?.clave).toBe('k8');
        vi.useRealTimers();
        expect(leerSalidaSinConfirmar(9)).toBeNull();
        olvidarSalidaSinConfirmar(8);
        expect(leerSalidaSinConfirmar(8)).toBeNull();
    });
});

describe('la del equipo y las de la base, juntas (D2/D4)', () => {
    const dinero = (n) => `$${n}`;
    const local = { clave: 'k', monto: 10, etiqueta: 'Remesa', motivo: 'La caja no contestó.', caja: { clave: 'k' } };
    const fila = (x) => ({ movimiento: 7, clave_envio: 'k', monto: 10, concepto: 'Remesa · x', estado: 'sin_confirmar', registrado_por: { id: 1, nombre: 'Ana' }, operacion_bolsa: null, ...x });

    it('la misma no sale dos veces y conserva lo del equipo', () => {
        const p = unirPendientes(local, [fila()]);
        expect(p).toHaveLength(1);
        expect(p[0]).toMatchObject({ enElServidor: true, motivo: 'La caja no contestó.', registro: local, movimiento: 7 });
    });

    it('la que el servidor no recibió se dice distinto: esa no se confirma sola', () => {
        const [p] = unirPendientes(local, []);
        expect(p.enElServidor).toBe(false);
        expect(textoPendiente(p, dinero)).toMatch(/Toca «Confirmar con la caja»/);
        expect(textoPendiente(unirPendientes(null, [fila()])[0], dinero, 'Ana')).toBe('Confirmando con la caja… Salida de $10 (Remesa · x), de Ana. No la anotes otra vez.');
    });

    it('la de un día cerrado sólo se revisa', () => {
        const [p] = unirPendientes(null, [fila({ estado: 'dia_cerrado' })]);
        expect(p.estado).toBe('dia_cerrado');
        expect(textoPendiente(p, dinero)).toMatch(/Revísala en la caja\.$/);
    });
});

describe('una de otro día no se vuelve a mandar: entraría en la caja de hoy', () => {
    const dinero = (n) => `$${n}`;
    const lunes = { clave: 'k', dia: '2026-12-21', monto: 20, etiqueta: 'Remesa' };
    it('de qué día es; sin día no se da por de hoy', () => {
        expect(esDeOtroDia(lunes, '2026-12-21')).toBe(false);
        expect(esDeOtroDia(lunes, '2026-12-24')).toBe(true);
        expect(esDeOtroDia({ clave: 'k' }, '2026-12-24')).toBe(true);
    });
    it('la apartada no frena, y una nueva sin confirmar no la pisa', () => {
        guardarSalidaSinConfirmar(5, lunes);
        expect(apartarParaRevisar(5, lunes)).toBe(true);
        expect(leerSalidaSinConfirmar(5)).toBeNull();
        const nueva = { clave: 'n', dia: '2026-12-24', monto: 3 };
        guardarSalidaSinConfirmar(5, nueva);
        expect(unirPendientes(leerSalidaSinConfirmar(5), [], leerPorRevisar(5)).map((p) => [p.clave, p.estado]))
            .toEqual([['n', 'sin_confirmar'], ['k', 'dia_cerrado']]);
        quitarPorRevisar(5, 'k');
        expect(leerPorRevisar(5)).toEqual([]);
        olvidarSalidaSinConfirmar(5);
    });
    it('si era mixta, dice que la parte de la bolsa sigue registrada', () => {
        const [p] = unirPendientes(null, [], [{ ...lunes, bolsa: { operacion: { folio: 'V-9' } } }]);
        expect(textoPendiente(p, dinero)).toMatch(/La parte de la bolsa \(V-9\) sigue registrada/);
    });
    it('si el servidor ya anuló la parte de la bolsa, no dice que sigue registrada', () => {
        const [p] = unirPendientes(null, [], [{ ...lunes, bolsaAnulada: true, bolsa: { operacion: { folio: 'V-9' } } }]);
        expect(textoPendiente(p, dinero)).toMatch(/\(V-9\) ya se anuló/);
        expect(textoPendiente(p, dinero)).not.toMatch(/sigue registrada/);
    });
    it('sólo «de otro día» con no_salio va a revisión', () => {
        expect(esDeOtraCaja({ error: { codigo: 'otro_dia', noSalio: true } })).toBe(true);
        expect(esDeOtraCaja({ codigo: 'otro_dia', noSalio: true })).toBe(true);
        expect(esDeOtraCaja({ error: { codigo: 'otro_dia' } })).toBe(false);
        expect(esDeOtraCaja({ error: { noSalio: true } })).toBe(false);
    });
    it('dice si quedó guardada', () => {
        expect(guardarSalidaSinConfirmar(5, lunes)).toBe(true);
        olvidarSalidaSinConfirmar(5);
        const circular = {}; circular.yo = circular;
        expect(guardarSalidaSinConfirmar(5, circular)).toBe(false);
    });
});

describe('una salida sin confirmar da UNA sola indicación', () => {
    const error = (texto, mas = {}) => Object.assign(new Error(texto), mas);
    const DE_NUEVO = /intenta de nuevo|vuelve a (intentar|anotar|guardar|apretar|tocar)/i;

    it('la red cortada no suma «intenta de nuevo» a «no la anotes otra vez»', () => {
        for (const e of [error('Failed to fetch'), error('Failed to send a request to the Edge Function', { sinConfirmar: true }), error('cualquier cosa rara'), null, undefined]) {
            expect(motivoDeSalida(e)).toBeNull();
            expect(avisoDeSalida(motivoDeSalida(e))).toBe(TEXTO_SIN_CONFIRMAR);
            expect(avisoDeSalida(motivoDeSalida(e), 'OTR-1')).not.toMatch(DE_NUEVO);
        }
    });

    it('tampoco cuando contestó el servidor y no sabe si salió', () => {
        const e = error('La caja no contestó y no se sabe si la salida se hizo. Vuelve a intentarlo en un minuto.', { conCuerpo: true, sinConfirmar: true });
        expect(motivoDeSalida(e)).toBeNull();
    });

    it('ni cuando el servidor manda un error técnico o pide repetir', () => {
        for (const m of ['Signal timed out.', 'NO_SE_PUDO', 'error sending request for url (https://x)', 'No se pudo leer quién recibió la salida. Vuelve a intentarlo.', 'No se pudo guardar. Intenta de nuevo.']) {
            expect(motivoDeSalida(error(m, { conCuerpo: true })), m).toBeNull();
        }
    });

    it('un motivo de verdad se sigue leyendo', () => {
        const m = motivoDeSalida(error('Esa boleta ya se usó.', { conCuerpo: true }));
        expect(avisoDeSalida(m)).toBe(`Esa boleta ya se usó. ${TEXTO_SIN_CONFIRMAR}`);
    });

    it('si hay que mirar la caja, eso es lo único que se pide', () => {
        for (const texto of [
            'Ese intento quedó anulado sin saber si la caja lo anotó. Revisa en la caja si salió antes de repetirlo.',
            'Ese movimiento no llegó a confirmarse en la caja. Revisa en la caja si está antes de repetirlo.',
        ]) {
            const m = motivoDeSalida(error(texto, { conCuerpo: true, sinConfirmar: true }));
            expect(m).toBe(texto);
            expect(avisoDeSalida(m, 'OTR-1')).toBe(texto);
        }
    });
});
