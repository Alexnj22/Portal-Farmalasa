// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { filasDelCambio, fijarPreciosDeProducto } from '../../supabase/functions/_shared/erp-regulado.ts';

// A qué fila de la ficha va un cambio de precio (2026-12-21). Datos reales de
// PANADOL SINUSITIS (1337) y BUSCAPINA (3196).
const fila = (id_prp, id_pp, precios, mas = {}) => ({
    exis: true, id_prp: String(id_prp), id_pp: String(id_pp), des: '1X24', unidad: '24', costo: '5.3196',
    bar: '7451079003318', precios: precios.map((x) => x.toFixed(4)), oculta: false, ...mas,
});
const VIEJA = fila(1595, 194, [10.38, 8.85, 8.3, 8.1, 7.3, 5.8719, 0.01]);
const BUENA = fila(7269, 194, [10.72, 9.9, 9.3, 9.1, 8.15, 5.8719, 0.01]);
const SOBRE = fila(1597, 1, [0.4842, 0.45, 0.4, 0.4, 0.35, 0.2446, 0.01]);
const ficha = (...presentaciones) => ({ nombre: 'PANADOL', presentaciones });
const CAMBIO = { idPp: 194, precios: [null, 9.15, 8.6, 8.4, 7.5, null, null], antes: [null, 9.9, 9.3, 9.1, 8.15, null, null] };

describe('a qué presentación va un cambio de precio', () => {
    it('con dos visibles de distinto precio, sólo la que tenía el precio de antes', () => {
        expect(filasDelCambio(ficha(VIEJA, SOBRE, BUENA), CAMBIO)).toEqual([2]);
    });
    it('una oculta no cuenta, aunque sea del mismo tipo', () => {
        expect(filasDelCambio(ficha({ ...VIEJA, oculta: true }, BUENA), { ...CAMBIO, antes: undefined })).toEqual([1]);
        expect(() => filasDelCambio(ficha({ ...VIEJA, oculta: true }), CAMBIO)).toThrow(/no está visible/);
    });
    it('dos legítimas con el mismo precio (Buscapina) cambian las dos', () => {
        const p = [15.81, 13.95, 13.45, 13, 12.65];
        const f = ficha(fila(3953, 9, [...p, 9.8955, 0.01]), fila(5593, 9, [...p, 9.2501, 0.01], { bar: '7501037908619' }));
        expect(filasDelCambio(f, { idPp: 9, precios: [null, 14, null, null, null, null, null], antes: [null, 13.95, null, null, null, null, null] })).toEqual([0, 1]);
    });
    it('si ninguna calza, o no se sabe el precio de antes, no se escribe', () => {
        const otra = { ...BUENA, precios: BUENA.precios.map((x, k) => (k === 4 ? '8.2000' : x)) };
        expect(() => filasDelCambio(ficha(VIEJA, otra), CAMBIO)).toThrow(/No se cambió nada/);
        expect(() => filasDelCambio(ficha(VIEJA, BUENA), { ...CAMBIO, antes: undefined })).toThrow(/No se cambió nada/);
    });
    it('con el número de la fila va a esa, aunque haya otra igual', () => {
        expect(filasDelCambio(ficha(VIEJA, SOBRE, BUENA), { idPp: 194, idPrp: '7269', precios: CAMBIO.precios })).toEqual([2]);
        expect(() => filasDelCambio(ficha(VIEJA, BUENA), { ...CAMBIO, idPrp: '1' })).toThrow(/no está visible/);
    });
    it('el reintento de una escritura que sí entró encuentra la misma fila', () => {
        const ya = { ...BUENA, precios: ['10.7200', '9.1500', '8.6000', '8.4000', '7.5000', '5.8719', '0.0100'] };
        expect(filasDelCambio(ficha(VIEJA, ya), CAMBIO)).toEqual([1]);
    });
    it('si una tiene el precio de antes, la que ya tenía el nuevo no entra', () => {
        const ya = { ...VIEJA, precios: ['10.7200', '9.1500', '8.6000', '8.4000', '7.5000', '5.8719', '0.0100'] };
        expect(filasDelCambio(ficha(ya, BUENA), CAMBIO)).toEqual([1]);
    });
});

describe('fijarPreciosDeProducto con dos visibles', () => {
    afterEach(() => vi.unstubAllGlobals());

    const html = (filas) => `<input id="id_producto" value="1337"><input id="descripcion" value="PANADOL">
      <table><tbody id="presentacion_table">${filas.map((p) => `<tr class="exis"><input class="id_pres_prod" value="${p.id_prp}">
      <input class="presentacion" value="${p.id_pp}"><td class="descripcion_p">${p.des}</td><td class="unidad_p">${p.unidad}</td>
      <td class="costo">${p.costo}</td><td class="bar">${p.bar}</td>${p.precios.map((x, k) => `<td class="precio${k}">${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

    it('manda la vieja idéntica y cambia sólo la buena', async () => {
        let filas = [VIEJA, SOBRE, BUENA];
        const enviados = [];
        vi.stubGlobal('fetch', vi.fn(async (_url, op = {}) => {
            if (op.method === 'POST' || op.body) {
                const lista = new URLSearchParams(String(op.body)).get('lista');
                enviados.push(lista);
                filas = lista.split(';').filter(Boolean).map((r, i) => ({ ...filas[i], precios: r.split(',')[7].split('#').filter(Boolean) }));
                return new Response('{"typeinfo":"Success"}', { status: 200 });
            }
            return new Response(html(filas), { status: 200 });
        }));
        const f = await fijarPreciosDeProducto('c', 1337, [CAMBIO]);
        expect(enviados).toHaveLength(1);
        expect(f.presentaciones[0].precios).toEqual(VIEJA.precios);
        expect(f.presentaciones[1].precios).toEqual(SOBRE.precios);
        expect(f.presentaciones[2].precios).toEqual(['10.7200', '9.1500', '8.6000', '8.4000', '7.5000', '5.8719', '0.0100']);
    });
    it('sin una que calce no manda nada a la caja', async () => {
        const f = vi.fn(async () => new Response(html([VIEJA, { ...BUENA, precios: VIEJA.precios }]), { status: 200 }));
        vi.stubGlobal('fetch', f);
        await expect(fijarPreciosDeProducto('c', 1337, [CAMBIO])).rejects.toThrow(/No se cambió nada/);
        expect(f).toHaveBeenCalledTimes(1);
    });
});
