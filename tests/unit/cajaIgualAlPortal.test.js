// Lo que se cobra es lo que tiene la CAJA (2026-12-23). Una caja de mentira que
// guarda de verdad, y que puede guardar y no contestar.
import { describe, expect, it } from 'vitest';
import { enviarPreventaALaCaja, prepararCobroEnLaCaja } from '../../supabase/functions/_shared/preventaCaja.ts';
import { diferenciaConLaCaja } from '@nucleo/utils/cobroDeCaja.js';

const LOTES = { 5: [[900, 'A'], [901, 'B']], 6: [[910, 'C']] };
function caja() {
    const e = { guardada: null, contesta: true, escribe: true };
    const filaDe = (r) => `<tr id_detalle='1'><td>\n ${r.id}\n </td><td>P</td><input id='unidades' value='${r.unidades}'><input id='exento' value='0'>`
        + `<input id="cant" value="${r.cantidad}"><select class="lote-select"><option value='${r.id_lote}' selected>X</option></select>`
        + `<select class="sel"><option value="${r.id_presentacion}" selected>U</option></select><select class="sel_r"><option data-key-precio="precio" selected value="${r.precio}">x</option></select>`
        + `<input id='precio_venta' value='${r.precio}'><input id='subtotal_fin' value='${r.subtotal}'></tr>`;
    const http = {
        async get() { return ['fecha:2026-12-23', 'id_apertura:1', 'turno:1', 'caja:1'].map((x) => `<input id="${x.split(':')[0]}" value="${x.split(':')[1]}">`).join(''); },
        async post(_p, d) {
            if (d.process === 'consultar_stock') {
                return JSON.stringify({ tr: `<td id='cant_stock'>50</td><input id='exento' name='exento' value='0'><input id='unidades' name='unidades' value='1'><x data-regulado='1'>`
                    + `<select class="lote-select">${LOTES[d.id_producto].map(([id, n]) => `<option data-stock='50' data-vencimiento='2028-01-01' value='${id}'>${n}</option>`).join('')}</select>`
                    + `<select class="sel form-control"><option selected value="11">UNIDAD</option></select><select class="sel_r"><option data-key-precio="precio" value="2.50">2.50</option></select>` });
            }
            if (d.process === 'insert_preventa') {
                if (e.escribe) e.guardada = d;
                if (!e.contesta) throw new Error('timeout');
                return JSON.stringify({ typeinfo: 'Success', referencia: '12' });
            }
            if (d.process === 'get_referencias') return JSON.stringify({ success: true, options: e.guardada ? `<option value='900'>12|C|$5.00</option>` : '' });
            if (d.process === 'cargar_data') {
                const g = e.guardada;
                return JSON.stringify({ typeinfo: 'Success', id_factura: d.n_ref, codvende: g.codvende, tipo_documento: g.tipo_impresion, credito: '0', datos_extras: '',
                    select_cliente: `<option value="${g.id_cliente}" selected>C</option>`, lista: JSON.parse(g.json_arr).map(filaDe).join('') });
            }
            return '{}';
        },
    };
    return { e, http };
}
const venta = (mas = {}) => ({
    codigo: 'V-1', documento: 'consumidor_final', vendedor: '143', nota: 'PREVENTA V-1', total: 5, cliente: { id: '100', generico: false, motivo: null },
    renglones: [{ reserva_id: 0, producto_id: 5, nombre: 'CINCO', cantidad: 2, factor: 1, precio: 2.5, precio_normal: 2.5, lista_precio: null, subtotal: 5 }], ...mas,
});
const conLote = (nombre) => venta({ renglones: [{ ...venta().renglones[0], lote: { nombre, vence: '2028-01-01' } }] });
const cobro = (http, v, r) => prepararCobroEnLaCaja(http, '900', { total: 5, efectivo: 20, pago: 'contado', venta: v, enviados: r.renglones_caja });

describe('la caja guarda el cambio y no contesta', () => {
    const otras = {
        'otro cliente': venta({ cliente: { id: '200', generico: false, motivo: null } }),
        'otros productos o cantidades': venta({ renglones: [{ ...venta().renglones[0], producto_id: 6, nombre: 'SEIS' }] }),
        'otro lote': conLote('B'),
    };
    for (const [que, otra] of Object.entries(otras)) {
        it(`se deshace y se cobra con el mismo total: frena (${que})`, async () => {
            const { e, http } = caja();
            const original = await enviarPreventaALaCaja(http, venta());
            expect(await cobro(http, venta(), original)).toMatchObject({ motivo: null, caja_distinta: null });
            e.contesta = false;
            await expect(enviarPreventaALaCaja(http, otra, { idFactura: '900' })).rejects.toThrow(/no contestó/);
            // El portal volvió a la original; la caja tiene la otra, por el mismo total.
            const plan = await cobro(http, venta(), original);
            expect(plan.totales.total).toBe(5);
            expect(plan.caja_distinta).toBe(que);
            expect(plan.motivo).toContain('No se cobró');
            // Se guarda otra vez como se ve, y ya se puede cobrar.
            e.contesta = true;
            const r = await enviarPreventaALaCaja(http, venta(), { idFactura: '900' });
            expect(r.confirmada).toBe(true);
            expect(await cobro(http, venta(), r)).toMatchObject({ motivo: null, caja_distinta: null });
        });
    }
    it('sin compararla (lo de antes) esa venta se cobraba', async () => {
        const { e, http } = caja();
        await enviarPreventaALaCaja(http, venta());
        e.contesta = false;
        await expect(enviarPreventaALaCaja(http, otras['otro cliente'], { idFactura: '900' })).rejects.toThrow();
        expect((await prepararCobroEnLaCaja(http, '900', { total: 5, efectivo: 20, pago: 'contado' })).motivo).toBeNull();
    });
});

describe('la caja dice que sí pero no guardó', () => {
    const casos = {
        cantidad: venta({ renglones: [{ ...venta().renglones[0], cantidad: 3 }] }),
        cliente: venta({ cliente: { id: '200', generico: false, motivo: null } }),
        documento: venta({ documento: 'credito_fiscal' }),
    };
    for (const [que, v] of Object.entries(casos)) {
        it(`no la da por confirmada: ${que}`, async () => {
            const { e, http } = caja();
            await enviarPreventaALaCaja(http, venta());
            e.escribe = false;
            const r = await enviarPreventaALaCaja(http, v, { idFactura: '900' });
            expect(r.confirmada).toBe(false);
            expect(r.avisos.join(' ')).toContain('No se pudo confirmar');
        });
    }
});

describe('diferenciaConLaCaja', () => {
    const cab = { id_cliente: '100', tipo_documento: 'COF' };
    it('una caja que salió suelta de dos lotes es la misma venta', () => {
        const v = venta({ renglones: [{ producto_id: 5, cantidad: 1, factor: 10 }] });
        const filas = [{ id: ' 5 ', cantidad: 4, unidades: '1', id_lote: 900 }, { id: '5', cantidad: 6, unidades: '1', id_lote: 901 }, { id: '-999', cantidad: 1, unidades: '1', id_lote: 0 }];
        expect(diferenciaConLaCaja({ cabecera: cab, renglones: filas, venta: v, enviados: filas })).toBeNull();
    });
    it('cliente frecuente, con cualquiera de sus números, es el mismo', () => {
        const v = venta({ cliente: { id: '-2', generico: true } });
        const r = [{ id: '5', cantidad: 2, unidades: '1' }];
        for (const id of ['-2', '-1', '']) expect(diferenciaConLaCaja({ cabecera: { ...cab, id_cliente: id }, renglones: r, venta: v })).toBeNull();
        expect(diferenciaConLaCaja({ cabecera: cab, renglones: r, venta: v })).toBe('otro cliente');
    });
});
