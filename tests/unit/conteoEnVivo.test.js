import { describe, expect, it } from 'vitest';
import {
    OLVIDADO_MS, conMensaje, conPresentes, guardarConSumaPendiente, haceCuanto, loTienenAbierto, preguntaDeLaLista, quienCuentaQue, repetidoAlGuardar, repetidosPorRevisar, textoDeAbierto, textosDeYaContado,
} from '@nucleo/utils/conteoEnVivo';

const T = Date.parse('2026-12-26T15:00:00Z');
const hace = (min) => new Date(T - min * 60_000).toISOString();
const abre = (g, d, q, p, t = T) => conMensaje(g, { d, q, a: 'abre', p }, t);

describe('quién tiene abierto qué', () => {
    it('abrir, contar y soltar', () => {
        let g = abre([], 'a1', 'ana', 7);
        expect(loTienenAbierto(g, 7, 'yo', T)).toEqual(['ana']);
        expect(loTienenAbierto(g, 7, 'ana', T)).toEqual([]);
        g = conMensaje(g, { d: 'a1', q: 'ana', a: 'conto', p: 7 }, T);
        expect(quienCuentaQue(g, 'yo', T)).toEqual([{ quien: 'ana', producto: null }]);
        expect(conMensaje(g, { d: 'a1', q: 'ana', a: 'suelta' }, T)).toBe(g);
        expect(conMensaje(g, {}, T)).toBe(g);
    });
    it('guardar uno no suelta el siguiente que ya abrió', () => {
        const g = conMensaje(abre(abre([], 'a1', 'ana', 7), 'a1', 'ana', 8), { d: 'a1', q: 'ana', a: 'conto', p: 7 }, T);
        expect(loTienenAbierto(g, 8, 'yo', T)).toEqual(['ana']);
    });
    it('lo que quedó abierto y olvidado deja de contar', () => {
        const g = abre([], 'a1', 'ana', 7, T - OLVIDADO_MS);
        expect(loTienenAbierto(g, 7, 'yo', T)).toEqual([]);
        expect(quienCuentaQue(g, 'yo', T)).toEqual([{ quien: 'ana', producto: null }]);
    });
    it('quien se desconecta sale, y quien entra aparece sin producto', () => {
        const g = conPresentes(abre([], 'a1', 'ana', 7), [{ d: 'b1', q: 'luis' }], T);
        expect(quienCuentaQue(g, 'yo', T)).toEqual([{ quien: 'luis', producto: null }]);
        expect(conPresentes(g, [{ d: 'b1', q: 'luis' }], T)).toBe(g);
    });
    it('una persona en dos aparatos es una fila, con lo que tiene abierto', () => {
        const g = abre(conPresentes([], [{ d: 'a1', q: 'ana' }, { d: 'a2', q: 'ana' }], T), 'a2', 'ana', 9);
        expect(quienCuentaQue(g, 'yo', T)).toEqual([{ quien: 'ana', producto: 9 }]);
    });
    it('cómo se dice', () => {
        expect(textoDeAbierto([])).toBeNull();
        expect(textoDeAbierto(['Carlos Paz'])).toBe('Carlos Paz lo está contando ahora.');
        expect(textoDeAbierto(['Ana', 'Luis', 'Rosa'])).toBe('Ana, Luis y Rosa lo están contando ahora.');
        expect([0, 1, 59, 60, 60 * 30].map((m) => haceCuanto(hace(m), T))).toEqual(['hace un momento', 'hace 1 minuto', 'hace 59 minutos', 'hace 1 hora', 'hace 1 día']);
    });
});

const deAna = { id: 1, quien: 'ana', nombre: 'Ana Paz', cantidad: 12, presentacion: 'CAJA', lote: 'X1', vence: '2027-05-31', zona_id: 1, zona: 'Vitrina', cuando: hace(5) };
const mia = { presentacion: 'caja', lote: 'x1', vence: '2027-05-01', zona_id: 1, cantidad: 8 };

describe('ya lo contó otra persona', () => {
    it('dice quién, cuánto, el lote, dónde y hace cuánto', () => {
        expect(textosDeYaContado([deAna, { ...deAna, id: 2, cantidad: 3, cuando: hace(9) }], T)).toEqual(['Ana Paz ya contó 15 del lote X1 en Vitrina, hace 5 minutos.']);
    });
    it('a ciegas no dice cuánto, ni en la pregunta', () => {
        const ciego = { ...deAna, cantidad: null };
        expect(textosDeYaContado([ciego], T)).toEqual(['Ana Paz ya lo contó, lote X1 en Vitrina, hace 5 minutos.']);
        const { pregunta } = repetidoAlGuardar({ lineas: [ciego], linea: mia, yo: 'yo', donde: 'Vitrina', ahora: T });
        expect(pregunta).toMatchObject({ titulo: 'Ana Paz ya lo contó', detalle: 'Es el mismo producto y lote en Vitrina, hace 5 minutos.', total: null });
    });
    it('a ciegas tampoco se escapa por lo que la pantalla ya tenía', () => {
        const { pregunta } = repetidoAlGuardar({ lineas: [{ ...deAna, cantidad: null }], aqui: [deAna], linea: mia, yo: 'yo', ahora: T });
        expect(JSON.stringify([pregunta.titulo, pregunta.detalle, pregunta.total])).not.toContain('12');
        expect(repetidoAlGuardar({ aqui: [deAna], linea: mia, yo: 'yo', ahora: T }).pregunta.total).toBeNull();
        expect(repetidoAlGuardar({ aqui: [deAna], linea: mia, yo: 'yo', dirige: true, ahora: T }).pregunta.total).toBe(12);
    });
    it('quien puede verlo sabe cuánto queda si suma', () => {
        const r = repetidoAlGuardar({ lineas: [deAna], linea: mia, yo: 'yo', ahora: T });
        expect(r.confirmado).toBe(true);
        expect(r.pregunta).toMatchObject({ titulo: 'Ana Paz ya contó 12', total: 12, puedeCorregir: false });
        expect(r.pregunta.detalle).toContain('Si sumas, quedan 20.');
    });
    it('no pregunta por otro lote, otra zona, otra presentación ni por lo mío', () => {
        for (const x of [{ lote: 'Z' }, { zona_id: 2 }, { presentacion: 'BLISTER' }, { quien: 'yo' }]) {
            expect(repetidoAlGuardar({ lineas: [{ ...deAna, ...x }], linea: mia, yo: 'yo', ahora: T })).toEqual({ confirmado: false, pregunta: null });
        }
    });
    it('corregir lo propio conserva lo ya contestado y no se pregunta por sí mismo', () => {
        const propia = { id: 5, contado_por: 'yo', presentacion: 'CAJA', lote: 'X1', vence: '2027-05-31', cantidad: 8, confirmado: true };
        expect(repetidoAlGuardar({ lineas: [deAna], linea: mia, yo: 'yo', corregir: propia, ahora: T })).toEqual({ confirmado: true, pregunta: null });
        // Le cambió el lote a uno que Ana ya contó: ahí sí.
        expect(repetidoAlGuardar({ lineas: [deAna], linea: mia, yo: 'yo', corregir: { ...propia, lote: 'OTRO' }, ahora: T }).pregunta).not.toBeNull();
    });
    it('la lista de siempre ofrece sumar o corregir', () => {
        expect(preguntaDeLaLista({ nombre: 'Ana Paz', cantidad: 12, cuando: hace(5) }, 8, T)).toMatchObject({ titulo: 'Ana Paz ya contó 12', sumar: 'Sumar: quedan 20', corregir: 'Corregir: quedan 8' });
        const ciego = preguntaDeLaLista({ nombre: null, cantidad: null, cuando: hace(5) }, 8, T);
        expect(ciego).toMatchObject({ titulo: 'Otra persona ya lo contó', sumar: 'Sumar' });
    });
});

describe('repetidos por revisar antes de cerrar', () => {
    const l = (id, contado_por, confirmado, x = {}) => ({ id, contado_por, confirmado, product_id: 9, presentacion: 'CAJA', lote: 'X1', vence: '2027-05-31', cantidad: 3, created_at: hace(20 - id), products: { nombre: 'ACETA' }, ...x });
    it('sólo dos personas, el mismo lote y sin confirmar', () => {
        expect(repetidosPorRevisar([l(2, 'luis', false), l(1, 'ana', false)])).toMatchObject([{ producto: 'ACETA', lote: 'X1', dudosas: [2], partes: [{ id: 1, quien: 'ana' }, { id: 2, quien: 'luis' }] }]);
        expect(repetidosPorRevisar([l(1, 'ana', false), l(2, 'luis', true)])).toEqual([]);
        expect(repetidosPorRevisar([l(1, 'ana', false), l(2, 'ana', false)])).toEqual([]);
        expect(repetidosPorRevisar([l(1, 'ana', null), l(2, 'luis', null)])).toEqual([]);
        expect(repetidosPorRevisar([l(1, 'ana', false), l(2, 'luis', false, { lote: 'Z' })])).toEqual([]);
    });
});

describe('la suma cuya respuesta se perdió', () => {
    // La base: `p_sumar_a` suma una sola vez; `p_compara` no frena lo propio.
    const base = () => {
        const b = { fisico: 10, de: 'ana', cuando: 1, perder: 0, antesDeEntrar: false };
        b.mandar = async (_id, p) => {
            if (b.perder && b.antesDeEntrar) { b.perder -= 1; throw new Error('red'); }
            if (p.sumarA && b.cuando === p.sumarA) { b.fisico += p.fisicoCantidad; b.de = 'yo'; b.cuando += 1; }
            else if (p.sumarA && b.de === 'yo') { /* SIN_CAMBIO */ }
            else if ((p.compara || p.sumarA) && b.de !== 'yo') throw Object.assign(new Error('ya'), { codigo: 'YA_LO_CONTO_OTRA_PERSONA' });
            else { b.fisico = p.fisicoCantidad; b.de = 'yo'; b.cuando += 1; }
            if (b.perder) { b.perder -= 1; throw new Error('red'); }
            return { fisico: b.fisico };
        };
        return b;
    };
    const suma = { fisicoCantidad: 5, estadoItem: 'CONTADO', sumarA: 1 };
    const auto = (n) => ({ fisicoCantidad: n, estadoItem: 'CONTADO', compara: true });
    it.each([[false], [true]])('repetir lo mismo no borra lo de la otra persona (sin llegar a entrar: %s)', async (antesDeEntrar) => {
        const b = Object.assign(base(), { perder: 1, antesDeEntrar }); const m = new Map();
        await expect(guardarConSumaPendiente(m, 'x', suma, b.mandar)).rejects.toThrow('red');
        expect(await guardarConSumaPendiente(m, 'x', auto(5), b.mandar)).toEqual({ fisico: 15 });
        expect(b.fisico).toBe(15);
        expect(m.size).toBe(0);
        // Ya contestó: corregir lo propio vuelve a ser lo de siempre.
        expect(await guardarConSumaPendiente(m, 'x', auto(16), b.mandar)).toEqual({ fisico: 16 });
    });
    it('si cambió la cantidad, aclara la suma y no guarda lo nuevo', async () => {
        for (const otra of [auto(6), auto(0), { fisicoCantidad: null, estadoItem: 'PENDIENTE', compara: false }]) {
            const b = Object.assign(base(), { perder: 1 }); const m = new Map();
            await guardarConSumaPendiente(m, 'x', suma, b.mandar).catch(() => {});
            expect(await guardarConSumaPendiente(m, 'x', otra, b.mandar)).toEqual({ fisico: 15, sumaAnterior: 5 });
            expect(b.fisico).toBe(15);
        }
    });
    it('«Corregir» manda lo nuevo, y si otra persona guardó después se pregunta de nuevo', async () => {
        const b = Object.assign(base(), { perder: 1 }); const m = new Map();
        await guardarConSumaPendiente(m, 'x', suma, b.mandar).catch(() => {});
        expect(await guardarConSumaPendiente(m, 'x', { ...auto(6), compara: false }, b.mandar)).toEqual({ fisico: 6 });
        const c = Object.assign(base(), { perder: 1, antesDeEntrar: true });
        await guardarConSumaPendiente(m, 'x', suma, c.mandar).catch(() => {});
        c.cuando = 9;
        await expect(guardarConSumaPendiente(m, 'x', auto(5), c.mandar)).rejects.toMatchObject({ codigo: 'YA_LO_CONTO_OTRA_PERSONA' });
        expect(m.size).toBe(0);
        expect(c.fisico).toBe(10);
    });
});

it('por zonas no ofrece «Corregir» lo que se contó en la lista de siempre', () => {
    const l = { presentacion: 'CAJA', lote: 'X1', vence: '2027-05-31', cantidad: 8 };
    const de = (x) => repetidoAlGuardar({ lineas: [{ ...l, quien: 'ana', cuando: hace(5), ...x }], linea: l, yo: 'yo', dirige: true, ahora: T }).pregunta.puedeCorregir;
    expect(de({ id: null, clave: null })).toBe(false);
    expect(de({ id: 7 })).toBe(true);
});

describe('guardarConteoItem recuerda la suma por persona', () => {
    it('quien entra después en el mismo equipo no hereda la suma de la otra', async () => {
        const { supabase } = await import('@nucleo/supabaseClient');
        const { createConteoInventarioSlice } = await import('@nucleo/store/slices/conteoInventarioSlice');
        const { vi } = await import('vitest');
        let quien = 'carlos';
        const sesion = vi.spyOn(supabase.auth, 'getSession').mockImplementation(async () => ({ data: { session: { user: { id: quien } } } }));
        const rpc = vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } }).mockResolvedValue({ data: { fisico: 15 }, error: null });
        const estado = {}; Object.assign(estado, createConteoInventarioSlice(() => {}, () => estado));
        const auto = { fisicoCantidad: 5, nota: null, estadoItem: 'CONTADO', compara: true };
        await estado.guardarConteoItem('x', { ...auto, compara: false, sumarA: 'h1' }).catch(() => {});
        quien = 'rosa';
        await estado.guardarConteoItem('x', auto);
        expect(rpc.mock.calls[1][1]).toMatchObject({ p_item_id: 'x', p_compara: true });
        expect(rpc.mock.calls[1][1].p_sumar_a).toBeUndefined();
        quien = 'carlos';
        await estado.guardarConteoItem('x', auto);
        expect(rpc.mock.calls[2][1]).toMatchObject({ p_item_id: 'x', p_sumar_a: 'h1', p_fisico_cantidad: 5 });
        sesion.mockRestore(); rpc.mockRestore();
    });
});
