// «No pude leerlo» nunca es «no tiene abonos», ni «no entendí» es «dijo que no».
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.stubGlobal('Deno', { env: { get: () => '' } });
const { abonosDelCredito, abonarEnOrigen } = await import('../../supabase/functions/_shared/creditos.ts');

const contesta = (status, texto) => vi.stubGlobal('fetch', vi.fn(async (url) =>
    /abono_credito\.php/.test(String(url)) ? new Response(texto, { status }) : new Response('{"success":true}', { status: 200 })));
afterEach(() => vi.unstubAllGlobals());

const tabla = (filas) => `<table><tbody id="appas">${filas}</tbody></table>`;

describe('abonosDelCredito', () => {
    it('lee la tabla, y vacía es vacía', async () => {
        contesta(200, tabla('<tr><td>21-12-2026</td><td>10:00</td><td>Efectivo</td><td>PORTAL A1</td><td>$5.00</td><td><a id="77">x</a></td></tr>'));
        expect(await abonosDelCredito('c', 1, '9')).toEqual([{ erp_id: '77', fecha: '2026-12-21', hora: '10:00', forma: 'Efectivo', documento: 'PORTAL A1', monto: 5 }]);
        contesta(200, tabla(''));
        expect(await abonosDelCredito('c', 1, '9')).toEqual([]);
    });
    it('sin la tabla o con un HTTP que no es 200, lanza', async () => {
        contesta(200, '<html>Inicia sesión</html>');
        await expect(abonosDelCredito('c', 1, '9')).rejects.toThrow(/tabla de abonos/);
        contesta(502, tabla(''));
        await expect(abonosDelCredito('c', 1, '9')).rejects.toThrow(/HTTP 502/);
    });
});

describe('la página del crédito sin tabla', () => {
    const formulario = '<input type="hidden" id="id_factura" value="9"><input id="monto"><select id="tipo_doc"></select><input id="num_doc">';
    it('con su formulario y su número, no tiene abonos', async () => {
        contesta(200, `<div>${formulario}</div>`);
        expect(await abonosDelCredito('c', 1, '9')).toEqual([]);
    });
    it('de otro crédito, a medias, cortada o pidiendo la clave, lanza', async () => {
        for (const pagina of [
            formulario.replace('value="9"', 'value="99"'),
            '<input type="hidden" id="id_factura" value="9"><input id="monto">',
            `${formulario}<table><tbody id="appas"><tr><td>21-12-2026</td>`,
            `${formulario}<input type="password" id="password">`,
            '',
        ]) {
            contesta(200, pagina);
            await expect(abonosDelCredito('c', 1, '9'), pagina).rejects.toThrow(/tabla de abonos/);
        }
    });
});

describe('abonarEnOrigen', () => {
    const con = (status, texto) => vi.stubGlobal('fetch', vi.fn(async () => new Response(texto, { status })));
    it('sí y no son respuestas; lo ilegible lanza', async () => {
        con(200, '{"typeinfo":"Success","id_abono_credito":5}');
        expect((await abonarEnOrigen('c', '9', 5, 'Efectivo', 'PORTAL A1')).ok).toBe(true);
        con(200, '{"typeinfo":"Error","msg":"no"}');
        expect((await abonarEnOrigen('c', '9', 5, 'Efectivo', 'PORTAL A1')).ok).toBe(false);
        con(502, '<html>502</html>');
        await expect(abonarEnOrigen('c', '9', 5, 'Efectivo', 'PORTAL A1')).rejects.toThrow(/no contestó claro/);
        con(200, 'Fatal error');
        await expect(abonarEnOrigen('c', '9', 5, 'Efectivo', 'PORTAL A1')).rejects.toThrow(/no contestó claro/);
    });
});
