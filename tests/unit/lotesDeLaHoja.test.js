import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { botonesDePregunta, estaVacio, faltaEn, porGuardar, prepararHoja, renglonDe, renglonNuevo, resumenDeRenglon, sinLasDeAqui, textoDeGuardar } from '@nucleo/utils/lotesDeLaHoja';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc } }));
const { anotarVarias } = await import('@nucleo/data/inventarioInicial');

const CAJA = { value: '1', label: 'CAJA', factor: 10 };
const UNIDAD = { value: '2', label: 'UNIDAD', factor: 1 };
const presentaciones = [CAJA, UNIDAD];
const r = (k, lote, vence, por, mas = {}) => ({ ...renglonNuevo(k), lote, vence, por, claves: { 1: `${k}-1`, 2: `${k}-2` }, ...mas });
const p = (cantidad, vineta = '') => ({ cantidad: String(cantidad), vineta: String(vineta) });
const base = { productId: 7, codigo: 'X' };
const hoja = (renglones, mas = {}) => prepararHoja({ renglones, presentaciones, llevaLote: true, vence: true, yo: 'yo', base, ...mas });
const guardada = (mas = {}) => ({ id: 50, quien: 'yo', presentacion: 'CAJA', factor: 10, lote: 'A1', vence: '2027-08-31', cantidad: 20, vineta: null, cuando: '2026-12-29T10:00:00Z', ...mas });

describe('los lotes de la hoja', () => {
    it('dos lotes, dos viñetas y dos presentaciones salen aparte, cada una con su viñeta', () => {
        const { lineas } = hoja([r('a', 'a1', '08/27', { 1: p(2, '9.50'), 2: p(3, '1') }), r('b', 'B2', '2028-01', { 1: p(1, '9,75') }), renglonNuevo('c')]);
        expect(lineas.map((l) => [l.lote, l.vence, l.presentacion, l.factor, l.cantidad, l.vineta])).toEqual([
            ['A1', '2027-08-31', 'CAJA', 10, 2, 9.5], ['A1', '2027-08-31', 'UNIDAD', 1, 3, 1], ['B2', '2028-01-31', 'CAJA', 10, 1, 9.75]]);
        expect(new Set(lineas.map((l) => l.clave)).size).toBe(3);
    });

    it('un renglón vacío no cuenta ni frena; uno a medias dice qué le falta', () => {
        expect(estaVacio(renglonNuevo('a'))).toBe(true);
        expect(hoja([renglonNuevo('a')])).toEqual({ nada: true });
        expect(hoja([r('a', 'A1', '08/27', { 1: p(2) }), r('b', '', '', { 1: p(5) })]).falta).toMatchObject({ k: 'b', campo: 'lote' });
        expect(faltaEn(r('a', 'A1', '13/27', {}), { presentaciones, llevaLote: true, vence: true }).campo).toBe('vence');
        expect(faltaEn(r('a', 'A1', '08/27', { 2: p('', 3) }), { presentaciones, llevaLote: true, vence: true }).campo).toBe('c:2');
        expect(faltaEn(r('a', '', '', { 1: p(1) }), { presentaciones, llevaLote: false, vence: false })).toBeNull();
    });

    it('el botón dice cuántos lotes y cuántas unidades, ya convertidas', () => {
        const a = r('a', 'A1', '08/27', { 1: p(3) }); const b = r('b', 'B2', '08/27', { 2: p(5) });
        expect(textoDeGuardar([a, b, renglonNuevo('c')], presentaciones, 'Guardar')).toBe('Guardar 2 lotes · 35 unidades');
        expect(textoDeGuardar([a, renglonNuevo('c')], presentaciones, 'Guardar')).toBe('Guardar');
    });

    it('ya contaste ese mismo: pregunta con el resultado de cada salida', () => {
        const mia = r('a', 'A1', '08/27', { 1: p(15) });
        const { pregunta } = hoja([mia], { ya: [guardada()] });
        expect(pregunta.titulo).toBe('Ya contaste 20 de este lote');
        expect(pregunta.opciones.map((o) => o.texto)).toEqual(['Sumar: quedan 35', 'Corregir: quedan 15']);
        expect(hoja([mia], { ya: [guardada()], respuestas: { [pregunta.id]: 'sumar' } }).lineas[0].reemplaza).toEqual([]);
        expect(hoja([mia], { ya: [guardada()], respuestas: { [pregunta.id]: 'corregir' } }).lineas[0].reemplaza).toEqual([50]);
        expect(hoja([mia], { ya: [guardada(), guardada({ id: 51, cantidad: 4 })], respuestas: { [pregunta.id]: 'corregir' } }).lineas[0].reemplaza).toEqual([50, 51]);
    });

    it('otra viñeta, otro lote u otro mes no es lo mismo', () => {
        const mia = r('a', 'A1', '08/27', { 1: p(15) });
        for (const otra of [{ vineta: 9.5 }, { lote: 'A2' }, { vence: '2027-09-30' }, { presentacion: 'UNIDAD', factor: 1 }]) expect(hoja([mia], { ya: [guardada(otra)] }).lineas).toHaveLength(1);
    });

    it('en el teléfono, el botón preferido de toda pregunta es el que no cambia nada', () => {
        for (const id of ['mia:x', 'otras:x', 'quitar', 'salir']) {
            const b = botonesDePregunta({ id, opciones: [{ id: 'sumar', texto: 'Sumar' }, { id: 'corregir', texto: 'Corregir' }], volver: 'Revisar' });
            expect(b.filter((x) => x.isPreferred)).toMatchObject([{ id: null, text: 'Revisar', style: 'cancel' }]);
        }
    });

    it('lo que espera señal sólo se puede sumar', () => {
        const { pregunta } = hoja([r('a', 'A1', '08/27', { 1: p(15) })], { enCola: [{ ...guardada(), id: undefined }] });
        expect(pregunta.opciones.map((o) => o.id)).toEqual(['sumar']);
    });

    it('dos renglones iguales en la misma hoja también preguntan', () => {
        const dos = [r('a', 'A1', '08/27', { 1: p(2) }), r('b', 'a1', '2027-08', { 1: p(3) })];
        const { pregunta } = hoja(dos);
        expect(pregunta.titulo).toBe('Pusiste dos veces este lote');
        expect(hoja(dos, { respuestas: { [pregunta.id]: 'sumar' } }).lineas).toHaveLength(2);
        expect(hoja(dos, { respuestas: { [pregunta.id]: 'corregir' } }).lineas.map((l) => l.cantidad)).toEqual([3]);
    });

    it('corregir una guardada: sin cambios no se manda; con cambios anula sólo la vieja', () => {
        const de = renglonDe(guardada(), presentaciones, 'a');
        expect(porGuardar([de])).toEqual([]);
        const cambiada = { ...de, claves: { 1: 'n1', 2: 'n2' }, por: { 1: p(18), 2: p(4) } };
        const { lineas } = hoja([cambiada], { ya: [guardada()] });
        expect(lineas.map((l) => [l.presentacion, l.cantidad, l.reemplaza])).toEqual([['CAJA', 18, [50]], ['UNIDAD', 4, []]]);
    });

    it('corregir una cuya presentación cambió no pone la cantidad en otra', () => {
        for (const otra of [{ presentacion: 'FRASCO', factor: 1 }, { factor: 12 }]) {
            const x = renglonDe(guardada(otra), presentaciones, 'a');
            expect(x.por).toEqual({}); expect(porGuardar([x])).toEqual([]);
            expect(hoja([{ ...x, lote: 'A9', claves: { 1: 'n1', 2: 'n2' } }]).falta).toMatchObject({ texto: 'Escribe cuántos hay.' });
        }
    });

    it('la misma línea, en la hoja o en la cola, no se cuenta como otra', () => {
        const ya = [guardada({ clave: 'a-1' }), guardada({ id: 51, clave: 'z' }), guardada({ id: 52, clave: 'c' }), guardada({ id: 53 })];
        expect(sinLasDeAqui(ya, [r('a', 'A1', '08/27', { 1: p(2) }, { mandadas: { 2: ['z'] } })], [{ clave: 'c' }]).map((l) => l.id)).toEqual([53]);
    });

    it('lo que contó otra persona conserva su pregunta', () => {
        const x = hoja([r('a', 'A1', '08/27', { 1: p(15) }), r('b', 'B2', '08/27', { 1: p(1) })], { ya: [guardada({ quien: 'ana', nombre: 'Ana Ruiz' })] });
        expect(x.pregunta.opciones.map((o) => o.texto)).toEqual(['Es otro estante, sumar', 'Guardar sólo lo demás']);
        const con = (o) => hoja([r('a', 'A1', '08/27', { 1: p(15) }), r('b', 'B2', '08/27', { 1: p(1) })], { ya: [guardada({ quien: 'ana', nombre: 'Ana Ruiz' })], respuestas: { [x.pregunta.id]: o } });
        expect(con('no').lineas.map((l) => l.lote)).toEqual(['B2']);
        expect(con('sumar').lineas.map((l) => l.confirmado)).toEqual([true, false]);
    });

    it('sin producto identificado no se compara', () => {
        const una = [{ value: 'una', label: null, factor: 1 }];
        const x = prepararHoja({ renglones: [{ ...renglonNuevo('a'), por: { una: p(4) }, claves: { una: 'k' } }], presentaciones: una, ya: [guardada()], yo: 'yo', base: { productId: null } });
        expect(x.lineas).toMatchObject([{ presentacion: null, factor: 1, cantidad: 4, lote: null, clave: 'k' }]);
    });

    it('el renglón cerrado se lee completo', () => {
        expect(resumenDeRenglon(r('a', 'a1', '08/25', { 1: p(2, 9.5) }), presentaciones, '2026-12-29')).toEqual({ titulo: 'Lote A1', vence: '2025-08-31', vencido: true, partes: [{ texto: '2 cajas × 10', vineta: 9.5 }] });
    });
});

describe('guardar varias desde la página', () => {
    const l = (mas = {}) => ({ clave: 'k', presentacion: 'CAJA', factor: 10, lote: 'A', vence: null, cantidad: 5, vineta: null, reemplaza: [], costo: 0, costoNuestro: 0, productId: 7, ...mas });
    it('sin saber si entró, cambiarla la reemplaza: ni se pierde el cambio ni se cuenta dos veces', async () => {
        const base = new Map(); let id = 0; const anuladas = []; let caida = true;
        rpc.mockImplementation(async (f, p) => {
            if (f === 'inventario_inicial_anular') { anuladas.push(p.p_linea); return { data: null, error: null }; }
            if (!base.has(p.p_clave)) base.set(p.p_clave, { id: ++id, cantidad: p.p_cantidad });
            if (caida) return { data: null, error: { message: 'Failed to fetch' } };
            return { data: base.get(p.p_clave).id, error: null };
        });
        const intentos = new Map(); let n = 0; const clave = () => `n${++n}`;
        expect((await anotarVarias(1, [l()], intentos, clave)).rechazadas).toHaveLength(1);
        caida = false;
        expect((await anotarVarias(1, [l({ cantidad: 8 })], intentos, clave)).guardadas).toHaveLength(1);
        const vivas = [...base.values()].filter((x) => !anuladas.includes(x.id));
        expect(vivas.map((x) => x.cantidad)).toEqual([8]);
        expect(intentos.size).toBe(0);
    });
    it('si el cambio se rechaza, corregirlo no devuelve la cantidad vieja', async () => {
        const base = new Map(); let id = 0; const anuladas = []; let caida = true;
        rpc.mockImplementation(async (f, p) => {
            if (f === 'inventario_inicial_anular') { anuladas.push(p.p_linea); return { data: null, error: null }; }
            if (p.p_cantidad === 8) return { data: null, error: { message: 'VENCIMIENTO_INVALIDO' } };
            if (!base.has(p.p_clave)) base.set(p.p_clave, { id: ++id, cantidad: p.p_cantidad });
            return caida ? { data: null, error: { message: 'Failed to fetch' } } : { data: base.get(p.p_clave).id, error: null };
        });
        const intentos = new Map(); let n = 0; const clave = () => `n${++n}`;
        await anotarVarias(1, [l()], intentos, clave);
        caida = false;
        expect((await anotarVarias(1, [l({ cantidad: 8 })], intentos, clave)).rechazadas[0].mandada).toBe('n1');
        expect((await anotarVarias(1, [l({ cantidad: 9 })], intentos, clave)).guardadas).toHaveLength(1);
        expect([...base.values()].filter((x) => !anuladas.includes(x.id)).map((x) => x.cantidad)).toEqual([9]);
        expect(intentos.size).toBe(0);
    });
});

describe('la hoja del teléfono', () => {
    it('usa una sola ventana: iOS no abre una mientras otra se está abriendo', () => {
        const hoja = readFileSync(resolve('apps/mobile/componentes/inventarioInicial/HojaDeConteo.js'), 'utf8');
        expect(hoja.match(/<Modal\b/g)).toHaveLength(1);
    });
});
