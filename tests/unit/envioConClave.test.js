import { describe, expect, it, vi } from 'vitest';
import { claveDelEnvio, trasEnviarVenta } from '@nucleo/utils/claveDeEnvio';
import { conClave, envioAnterior } from '../../supabase/functions/_shared/envioConClave.ts';

// La base de mentira: la clave primaria decide quién es el primero.
const base = () => {
    const filas = new Map();
    return {
        filas,
        rpc: vi.fn(async (fn, p) => {
            const e = filas.get(p.p_clave);
            if (fn === 'envio_terminar') { Object.assign(e, { listo: true, codigo_http: p.p_codigo, respuesta: p.p_respuesta }); return { error: null }; }
            if (e) return { data: { nuevo: false, segundos: 1, ...e }, error: null };
            filas.set(p.p_clave, { listo: false });
            return { data: { nuevo: true }, error: null };
        }),
    };
};
const responder = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
const pedir = (db, clave, hacer, mas = {}) => conClave(db, { clave, operacion: 'preventa', empleado: 'e1', responder, incierto: 'No se sabe.', sigue: 'Se está enviando.', cada: 5, ...mas }, hacer);
const CLAVE = 'clave-de-prueba-1';

describe('conClave: un envío repetido se hace una sola vez', () => {
    it('dos a la vez: trabaja uno y los dos contestan lo mismo', async () => {
        const db = base();
        const hacer = vi.fn(async () => { await new Promise((ok) => setTimeout(ok, 30)); return responder({ ok: true, preventa: 7 }); });
        const [a, b] = await Promise.all([pedir(db, CLAVE, hacer), pedir(db, CLAVE, hacer)]);
        expect(hacer).toHaveBeenCalledTimes(1);
        expect(await a.json()).toEqual({ ok: true, preventa: 7 });
        expect(await b.json()).toEqual({ ok: true, preventa: 7 });
    });
    it('dos ventas iguales con claves distintas son dos', async () => {
        const db = base();
        const hacer = vi.fn(async () => responder({ ok: true }));
        await pedir(db, CLAVE, hacer); await pedir(db, 'clave-de-prueba-2', hacer);
        expect(hacer).toHaveBeenCalledTimes(2);
    });
    it('sin clave se hace como antes', async () => {
        const db = base();
        const hacer = vi.fn(async () => responder({ ok: true }));
        await pedir(db, undefined, hacer);
        expect(hacer).toHaveBeenCalledTimes(1);
        expect(db.rpc).not.toHaveBeenCalled();
    });
    it('si no se pudo tomar la clave, no hace nada y dice que no se sabe', async () => {
        const hacer = vi.fn();
        const r = await pedir({ rpc: async () => ({ data: null, error: { message: 'x' } }) }, CLAVE, hacer);
        expect(hacer).not.toHaveBeenCalled();
        expect((await r.json()).codigo).toBe('NO_SE_SABE');
    });
    it('si el primero sigue trabajando, no lo repite', async () => {
        const db = base(); db.filas.set(CLAVE, { listo: false });
        const hacer = vi.fn();
        const r = await pedir(db, CLAVE, hacer, { espera: 20 });
        expect(hacer).not.toHaveBeenCalled();
        expect(await r.json()).toMatchObject({ codigo: 'NO_SE_SABE', error: 'Se está enviando.' });
    });
    it('el primero terminó sin saber: se averigua, no se hace otra vez', async () => {
        const db = base();
        const hacer = vi.fn(async () => responder({ ok: false, codigo: 'NO_SE_SABE', preventa_id: 7 }, 502));
        const alRepetir = vi.fn(async () => responder({ ok: true, preventa: 7 }));
        await pedir(db, CLAVE, hacer, { alRepetir });
        expect(await (await pedir(db, CLAVE, hacer, { alRepetir })).json()).toEqual({ ok: true, preventa: 7 });
        expect(hacer).toHaveBeenCalledTimes(1);
        expect(alRepetir).toHaveBeenCalledWith(expect.objectContaining({ preventa_id: 7 }));
    });
    it('cortado a la mitad: ni ese toque ni los siguientes hacen otra', async () => {
        const db = base();
        const hacer = vi.fn(async () => { throw new Error('se cortó'); });
        for (let i = 0; i < 3; i++) expect((await (await pedir(db, CLAVE, hacer)).json()).codigo).toBe('REVISAR');
        expect(hacer).toHaveBeenCalledTimes(1);
    });
    it('pasó de 3 minutos: no se hace otra, y si termina se contesta lo que dejó', async () => {
        const db = base(); db.filas.set(CLAVE, { listo: false, segundos: 200 });
        const hacer = vi.fn();
        expect((await (await pedir(db, CLAVE, hacer)).json()).codigo).toBe('REVISAR');
        Object.assign(db.filas.get(CLAVE), { listo: true, codigo_http: 200, respuesta: { ok: true, preventa: 7 } });
        expect(await (await pedir(db, CLAVE, hacer)).json()).toEqual({ ok: true, preventa: 7 });
        expect(hacer).not.toHaveBeenCalled();
    });
    it('si el primero se cayó, pide revisar', async () => {
        const db = base(); db.filas.set(CLAVE, { listo: false, segundos: 500 });
        const r = await pedir(db, CLAVE, vi.fn());
        expect((await r.json()).codigo).toBe('REVISAR');
    });
});

describe('envioAnterior: se cambió la venta y la de antes no se sabe', () => {
    const ver = (db, claves) => envioAnterior(db, { claves, operacion: 'preventa', empleado: 'e1' });
    it('no había llegado: queda cerrada, y si llega tarde ya no se hace', async () => {
        const db = base(); const hacer = vi.fn();
        expect(await ver(db, [CLAVE])).toBe(null);
        expect((await (await pedir(db, CLAVE, hacer)).json()).codigo).toBe('FALLO');
        expect(hacer).not.toHaveBeenCalled();
        expect(await ver(db, [CLAVE])).toBe(null);
    });
    it('llegó, o quedó en duda: devuelve lo que dijo', async () => {
        const db = base();
        db.filas.set(CLAVE, { listo: true, respuesta: { ok: true, preventa: { id: 7 } } });
        expect(await ver(db, ['clave-que-no-llego', CLAVE])).toEqual({ ok: true, preventa: { id: 7 } });
        db.filas.set(CLAVE, { listo: true, respuesta: { ok: false, codigo: 'NO_SE_SABE', preventa_id: 9 } });
        expect((await ver(db, [CLAVE])).preventa_id).toBe(9);
    });
    it('sigue corriendo o no se pudo leer: SIGUE; se cayó: no se sabe', async () => {
        const db = base(); db.filas.set(CLAVE, { listo: false, segundos: 500 });
        expect(await ver(db, [CLAVE])).toEqual({});
        db.filas.set(CLAVE, { listo: false, segundos: 10 });
        expect(await ver(db, [CLAVE])).toEqual({ codigo: 'SIGUE' });
        expect(await ver({ rpc: async () => ({ data: null, error: { message: 'x' } }) }, [CLAVE])).toEqual({ codigo: 'SIGUE' });
    });
    it('sin nada pendiente, sigue de largo', async () => {
        expect(await ver(base(), undefined)).toBe(null);
    });
});

describe('claveDelEnvio', () => {
    it('si cambió la venta, lleva las que siguen sin saberse', () => {
        const a = claveDelEnvio(null, { total: 5 });
        const b = claveDelEnvio(a, { total: 6 });
        expect(b.antes).toEqual([a.clave]);
        expect(claveDelEnvio(b, { total: 7 }).antes).toEqual([a.clave, b.clave]);
        expect(a.antes).toBeUndefined();
    });
    it('repite la clave sólo si es el mismo contenido', () => {
        const a = claveDelEnvio(null, { total: 5 });
        expect(claveDelEnvio(a, { total: 5 })).toBe(a);
        expect(claveDelEnvio(a, { total: 6 }).clave).not.toBe(a.clave);
        expect(claveDelEnvio(null, { total: 5 }).clave).not.toBe(a.clave);
    });
});

describe('trasEnviarVenta: qué pasa con un segundo toque', () => {
    const envio = { clave: 'c1', huella: 'h' };
    it('ya había llegado: el siguiente toque se vuelve a buscar', () => {
        const t = trasEnviarVenta({ ok: false, codigo: 'LLEGO', error: 'Esa venta sí llegó' }, { envio, repite: 7 });
        expect(t.marcas.repite).toBe(7);
        expect(t.aviso).toMatchObject({ titulo: 'No se envió otra vez', texto: 'Esa venta sí llegó' });
    });
    it('quedó en caja y el portal no la guardó: también se busca', () => {
        expect(trasEnviarVenta({ ok: false, codigo: 'REVISAR', preventa_id: 9, error: 'x' }, { envio }).marcas).toEqual({ envio: null, repite: 9 });
    });
    it('no se sabe ni cuál quedó: la misma clave, para que no nazca otra', () => {
        const t = trasEnviarVenta({ ok: false, codigo: 'REVISAR', error: 'No se sabe si la venta llegó a caja.' }, { envio });
        expect(t.marcas).toEqual({ envio, repite: null });
        expect(t.aviso.titulo).toBe('Revísala en caja');
    });
    it('no aparece en caja: pregunta antes de enviar otra', () => {
        const r = { ok: false, codigo: 'REVISAR', preventa_id: 9, se_puede_repetir: true, error: 'No está.' };
        expect(trasEnviarVenta(r, { envio })).toMatchObject({ marcas: { envio: null, repite: 9 }, aviso: { preguntar: true } });
        expect(trasEnviarVenta({ ...r, se_puede_repetir: undefined }, { envio }).aviso.preguntar).toBe(false);
    });
    it('sin saber: la misma clave, y manda el texto del servidor', () => {
        const t = trasEnviarVenta({ ok: false, codigo: 'NO_SE_SABE', sinSaber: true, varias: true, error: 'Hay más de una venta parecida' }, { envio, repite: 7 });
        expect(t.marcas).toEqual({ envio, repite: 7 });
        expect(t.aviso).toMatchObject({ titulo: 'Revísala en caja', texto: 'Hay más de una venta parecida' });
        expect(trasEnviarVenta({ ok: false, sinSaber: true, error: 'Failed to fetch' }, { envio }).aviso.texto).toMatch(/no se repite/);
    });
    it('falló y se sabe: clave nueva; sin respuesta de la función, la misma', () => {
        expect(trasEnviarVenta({ ok: false, codigo: 'FALLO', error: 'Caja cerrada.' }, { envio }).marcas.envio).toBe(null);
        expect(trasEnviarVenta({ ok: false, error: 'Sesión inválida' }, { envio }).marcas.envio).toBe(envio);
    });
    it('salió bien: nada queda pendiente', () => {
        expect(trasEnviarVenta({ ok: true }, { envio, repite: 7 })).toEqual({ marcas: { envio: null, repite: null }, aviso: null });
    });
});
