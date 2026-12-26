// Un corte a la vez por sucursal: lo que decide la función cuando ya hay otro.
// La carrera de verdad (dos conexiones) la resuelve la base con FOR UPDATE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anotarEnvio, cortesDeLaLista, NO_REPITAS, observarElCorte, terminarElCorte, tomarElCorte } from '../../supabase/functions/_shared/corteUnoALaVez.ts';

const fila = (id, conId = true) => `<tr><td>1</td><td>26-12-2026</td><td>12:00</td><td>x</td><td>1</td><td>C</td><td>10</td><td>0</td><td>${conId ? `<a href="v.php?id_corte=${id}">v</a>` : ''}</td></tr>`;
const lista = (...ids) => `<table><tr><th>Corte</th></tr>${ids.map((i) => fila(i)).join('')}</table>`;
const VIEJO = { tomado: false, motivo: 'por_verificar', token: 'viejo', enviado_at: '2026-12-26T18:00:00Z' };

let tomas, llamadas, portal, traer;
const base = {
    rpc: async (fn, args) => {
        llamadas.push([fn, args]);
        return { data: fn === 'caja_corte_tomar' ? tomas.shift() : true, error: null };
    },
    from: () => ({ select: () => ({ eq: () => ({ gte: async () => ({ data: portal.map((n) => ({ erp_corte_id: n })), error: null }) }) }) }),
};
const tomar = (listar) => tomarElCorte({ supabase: base, sala: 2, tipo: 'C', por: null, automatico: false, listar, traer });
const soltadas = () => llamadas.filter(([fn]) => fn === 'caja_corte_terminar');

beforeEach(() => { tomas = []; llamadas = []; portal = [100]; traer = vi.fn(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe('tomar el corte', () => {
    it('libre: lo toma sin leer la caja', async () => {
        tomas = [{ tomado: true, token: 't' }];
        const listar = vi.fn();
        expect((await tomar(listar)).freno).toEqual({ token: 't', enviado: false });
        expect(listar).not.toHaveBeenCalled();
    });
    it('otro lo tiene: rechaza sin leer la caja', async () => {
        tomas = [{ tomado: false, motivo: 'en_curso' }];
        const { rechazo } = await tomar(vi.fn());
        expect([rechazo.status, rechazo.cuerpo.motivo]).toEqual([409, 'en_curso']);
    });
    it.each([
        ['la caja no contesta', async () => { throw new Error('caída'); }],
        ['contesta otra página', async () => '<html><body>login</body></html>'],
        ['contesta vacío', async () => ''],
        ['la lista viene vacía y el portal sí tiene cortes', async () => lista()],
        ['un corte viene sin número', async () => `<table>${fila(0, false)}</table>`],
    ])('vencido y %s: sigue tomado', async (_, listar) => {
        tomas = [VIEJO];
        const { rechazo } = await tomar(listar);
        expect([rechazo.status, rechazo.cuerpo.motivo]).toEqual([503, 'sin_verificar']);
        expect(soltadas()).toEqual([]);
    });
    it('vencido y el corte sí salió: no se corta otro, y se pide traerlo', async () => {
        tomas = [VIEJO];
        const { rechazo } = await tomar(async () => lista(100, 101));
        expect(rechazo.cuerpo.motivo).toBe('sin_llegar');
        expect(rechazo.cuerpo.error).toContain('101');
        expect(traer).toHaveBeenCalledOnce();
        expect(soltadas()).toEqual([]);
    });
    it.each([['no lo trae', lista(100), [100]], ['viene vacía y el portal también', lista(), []]])(
        'la caja dijo que hizo el 101 y la lista %s: no se sabe, sigue tomado', async (_, html, enPortal) => {
            portal = enPortal;
            tomas = [{ ...VIEJO, estado: 'HECHO', erp_corte_id: 101 }];
            const { rechazo } = await tomar(async () => html);
            expect(rechazo.cuerpo.motivo).toBe('sin_verificar');
            expect(soltadas()).toEqual([]);
        });
    it('vencido y todo lo de la caja ya está en el portal: suelta ESE intento y lo toma', async () => {
        tomas = [VIEJO, { tomado: true, token: 'nuevo' }];
        expect((await tomar(async () => lista(100))).freno.token).toBe('nuevo');
        expect(soltadas()[0][1].p_token).toBe('viejo');
    });
    it('todo mensaje cabe en la pantalla (240)', async () => {
        const textos = [`La caja no contestó y no se sabe si el corte salió. ${NO_REPITAS}`];
        tomas = [VIEJO]; textos.push((await tomar(async () => '')).rechazo.cuerpo.error);
        tomas = [VIEJO]; textos.push((await tomar(async () => lista(100, 1234567))).rechazo.cuerpo.error);
        for (const t of textos) expect(t.length).toBeLessThanOrEqual(240);
    });
});

it('apagado: sin token no escribe nada', async () => {
    const f = { token: null, enviado: false };
    expect(await anotarEnvio(base, 2, f)).toBe(true);
    await terminarElCorte(base, 2, f, 5);
    expect(llamadas).toEqual([]);
});

it('la lista: salta el encabezado y el total', () => {
    expect(cortesDeLaLista(`${lista(7, 8)}<tr>${'<td>Total</td>'.repeat(9)}</tr>`)).toEqual([7, 8]);
});

describe('observar: nada del freno toca el corte', () => {
    const observar = (supabase, listar) => observarElCorte({ supabase, sala: 2, tipo: 'C', por: null, automatico: false, listar, espera: 0 });
    const anotado = () => llamadas.filter(([fn]) => fn === 'caja_corte_freno_anotar').map(([, a]) => a);
    it('anota que la lista real se leyó y trae el corte', async () => {
        tomas = [{ tomado: true, token: 't' }];
        const o = observar(base, async () => lista(100, 101));
        o.enviar();
        await o.terminar({ mandado: true, seSabe: true, idCorte: 101 });
        expect(anotado()).toEqual([expect.objectContaining({ p_resultado: 'pasa', p_lista_leida: true, p_lista_tiene: true })]);
        expect(soltadas()[0][1].p_erp_corte_id).toBe(101);
    });
    it('otro corte en curso: anota que habría frenado, y no toca la marca ajena', async () => {
        tomas = [{ tomado: false, motivo: 'en_curso', token: 'de-otro' }];
        const o = observar(base, async () => lista(100));
        o.enviar();
        await o.terminar({ mandado: true, seSabe: true, idCorte: 101 });
        expect(anotado()[0].p_resultado).toBe('en_curso');
        expect(soltadas()).toEqual([]);
    });
    it('la caja hizo un corte que su lista no trae: lo anota como no verificado', async () => {
        tomas = [{ tomado: true, token: 't' }];
        await observar(base, async () => lista(100)).terminar({ mandado: true, seSabe: true, idCorte: 101 });
        expect(anotado()[0]).toMatchObject({ p_lista_leida: false, p_detalle: expect.stringContaining('101') });
    });
    it('no lee la lista hasta darle tiempo a la captura de cortes', async () => {
        vi.useFakeTimers();
        try {
            tomas = [{ tomado: true, token: 't' }];
            const listar = vi.fn(async () => lista(101));
            const fin = observarElCorte({ supabase: base, sala: 2, tipo: 'C', por: null, automatico: false, listar })
                .terminar({ mandado: true, seSabe: true, idCorte: 101 });
            await vi.advanceTimersByTimeAsync(19_000);
            expect(listar).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1_500);
            await fin;
            expect(listar).toHaveBeenCalledOnce();
        } finally { vi.useRealTimers(); }
    });
    it('si la base falla, no lanza', async () => {
        const rota = { ...base, rpc: async () => ({ data: null, error: { message: 'caída' } }) };
        const o = observar(rota, async () => { throw new Error('caída'); });
        o.enviar();
        await expect(o.terminar({ mandado: true, seSabe: false, idCorte: null })).resolves.toBeUndefined();
    });
});
